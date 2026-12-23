/**
 * Windows only. One hidden helper per enabled watcher, including in packaged
 * builds. Only a verified floating Skydive window can start a text read.
 * Neither window titles nor the accessibility tree cross the process boundary.
 */
import { spawn } from 'node:child_process';
import { win32 } from 'node:path';

import type { Rect } from '../lib/geometry';

export interface SkydiveSample {
  id: string;
  /** Physical pixels, including negative coordinates on secondary monitors. */
  bounds: Rect;
  reply?: string;
}

// Windows PowerShell 5 includes the .NET Framework UI Automation client. Keep
// the Win32 enumeration callback in C# so per-window calls don't enter JS/PS.
export const SKYDIVE_DETECTOR = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
$references = @([System.Windows.Automation.AutomationElement].Assembly.Location,
                [System.Windows.Automation.ControlType].Assembly.Location,
                [System.Windows.Rect].Assembly.Location)
Add-Type -ReferencedAssemblies $references -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Automation;

public static class SkydiveProbe {
  delegate bool Visitor(IntPtr window, IntPtr data);
  struct Rect { public int left, top, right, bottom; }
  [DllImport("user32")] static extern bool EnumWindows(Visitor visitor, IntPtr data);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
  [DllImport("user32")] static extern int GetWindowLongW(IntPtr window, int index);
  [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int size);
  [DllImport("user32")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32")] static extern bool GetWindowRect(IntPtr window, out Rect bounds);
  [DllImport("user32")] static extern IntPtr MonitorFromWindow(IntPtr window, int flags);
  [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);

  static readonly Regex dedicated = Pattern(@"^(?:(?:chatgpt|openai|codex)[ ._-]?)?skydive(?:[ ._-](?:win(?:dows|32)?|app))?$");
  static readonly Regex shared = Pattern(@"^(?:chatgpt(?:-desktop)?|codex|openai)$");
  static readonly Regex toolbar = Pattern(@"^(?:(?:ChatGPT|OpenAI|Codex)[ \u2013\u2014-]+)?Skydive(?:[ \u2013\u2014-]+(?:ChatGPT|OpenAI|Codex|Toolbar|Bar))?$");
  static readonly Regex note = Pattern(@"^Skydive[ \u2013\u2014-]+(?:Note|Overlay|Annotations?|Response)$");
  static readonly Regex assistant = Pattern(@"^(?:skydive[ _-]?)?assistant[ _-]?(?:message|response|answer|reply|output)(?:[ _-]?(?:text|body))?$");
  static readonly Regex input = Pattern(@"(?:user[ _-]?message|prompt|composer|input|editor|textbox)");
  static Regex Pattern(string pattern) { return new Regex(pattern, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant); }

  // Never match a normal chat titled "Skydive". A shared host must have
  // a topmost tool surface, even if the title is an exact match.
  public static string Kind(string exe, string title, bool topmost) {
    bool own = dedicated.IsMatch(exe);
    if (!own && !(topmost && shared.IsMatch(exe))) return null;
    if (note.IsMatch(title)) return "note";
    if (toolbar.IsMatch(title) || (own && title == "")) return "bar";
    return null;
  }

  // Some Electron popovers keep a generic native title. Query only explicit
  // automation IDs in that case, never the names or values of chat controls.
  static bool HasToolbar(IntPtr window) {
    try {
      var id = AutomationElement.AutomationIdProperty;
      var condition = new OrCondition(new PropertyCondition(id, "skydive-toolbar"),
                                      new PropertyCondition(id, "skydive-bar"),
                                      new PropertyCondition(id, "skydive-composer"));
      return AutomationElement.FromHandle(window).FindFirst(TreeScope.Subtree, condition) != null;
    } catch { return false; }
  }

  public static string Reply(string text, bool tagged) {
    const string prefix = "HeySimp says:";
    text = text.Trim();
    if (text.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) text = text.Substring(prefix.Length).Trim();
    else if (!tagged) return null;
    return text.Length > 0 && text.Length <= 2000 ? text : null;
  }

  // Skip whole editable, user-message and interactive subtrees. Use the last
  // visible static Text with an assistant role or an explicit note prefix.
  static void Visit(AutomationElement element, int depth, bool tagged, ref int budget, ref string reply) {
    if (--budget < 0 || depth > 20) return;
    var info = element.Current;
    var type = info.ControlType;
    if (info.IsPassword || type == ControlType.Edit || type == ControlType.ComboBox ||
        type == ControlType.Button || type == ControlType.Hyperlink || type == ControlType.MenuItem) return;
    string id = info.AutomationId, css = info.ClassName;
    if (input.IsMatch(id) || input.IsMatch(css)) return;
    tagged |= assistant.IsMatch(id) || assistant.IsMatch(css);
    if (type == ControlType.Text) {
      if (!info.IsOffscreen && !info.IsKeyboardFocusable) reply = Reply(info.Name, tagged) ?? reply;
      return;
    }
    var walker = TreeWalker.RawViewWalker;
    for (var child = walker.GetFirstChild(element); child != null && budget > 0; child = walker.GetNextSibling(child))
      Visit(child, depth + 1, tagged, ref budget, ref reply);
  }

  static string Read(IntPtr window, int pid) {
    try {
      var root = AutomationElement.FromHandle(window);
      if (root.Current.ProcessId != pid) return null;
      int budget = 160;
      string reply = null;
      Visit(root, 0, false, ref budget, ref reply);
      return reply;
    } catch { return null; } // inaccessible, changed or closed
  }

  public static object Sample(bool read) {
    SetThreadDpiAwarenessContext(new IntPtr(-4)); // per-monitor aware v2
    var owners = new Dictionary<int,string>();
    // One process snapshot per tick. Resolving ProcessName for each HWND
    // separately would take a full system snapshot for every application.
    foreach (var process in Process.GetProcesses()) using (process) {
      string name = process.ProcessName;
      if (shared.IsMatch(name) || dedicated.IsMatch(name)) owners[process.Id] = name;
    }
    if (owners.Count == 0) return null;
    var notes = new Dictionary<int,IntPtr>();
    IntPtr bar = IntPtr.Zero;
    int owner = 0;
    Rect bounds = new Rect();
    EnumWindows(delegate(IntPtr window, IntPtr unused) {
      if (!IsWindowVisible(window) || IsIconic(window)) return true;
      bool topmost = (GetWindowLongW(window, -20) & 8) != 0;
      int pid;
      GetWindowThreadProcessId(window, out pid);
      string exe;
      if (!owners.TryGetValue(pid, out exe) || (!topmost && !dedicated.IsMatch(exe))) return true;
      int cloaked;
      if (DwmGetWindowAttribute(window, 14, out cloaked, 4) != 0 || cloaked != 0 ||
          MonitorFromWindow(window, 0) == IntPtr.Zero) return true;
      var title = new StringBuilder(128);
      GetWindowText(window, title, title.Capacity);
      string caption = title.ToString().Trim();
      string kind = Kind(exe, caption, topmost);
      if (kind == null && topmost && (caption == "" || shared.IsMatch(caption)) && HasToolbar(window)) kind = "bar";
      if (kind == "note" && read && !notes.ContainsKey(pid)) notes.Add(pid, window);
      Rect rect;
      if (kind == "bar" && bar == IntPtr.Zero && GetWindowRect(window, out rect) &&
          rect.right > rect.left && rect.bottom > rect.top) {
        owner = pid;
        bar = window;
        bounds = rect;
      }
      return true;
    }, IntPtr.Zero);
    if (bar == IntPtr.Zero) return null;
    IntPtr noteWindow;
    string reply = null;
    if (read) {
      if (notes.TryGetValue(owner, out noteWindow)) reply = Read(noteWindow, owner);
      if (reply == null) reply = Read(bar, owner);
    }
    return new {
      id = owner + ":" + (uint)bar.ToInt64(),
      bounds = new { x = bounds.left, y = bounds.top, width = bounds.right - bounds.left, height = bounds.bottom - bounds.top },
      reply = reply
    };
  }
}
'@
`;

/** Null is a normal idle heartbeat. Invalid data stops the helper. */
export function parseSkydiveSample(line: string, readReplies: boolean): SkydiveSample | null | undefined {
  if (line.length > 16_384) return undefined;
  let raw: unknown;
  try { raw = JSON.parse(line); } catch { return undefined; }
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object') return undefined;
  const { id, bounds, reply } = raw as Partial<SkydiveSample>;
  if (typeof id !== 'string' || !/^\d{1,10}:\d{1,20}$/.test(id) || !bounds) return undefined;
  const { x, y, width, height } = bounds;
  if (![x, y, width, height].every(Number.isSafeInteger) || width < 1 || height < 1 ||
      width > 65_536 || height > 65_536 || Math.abs(x) > 1_000_000 || Math.abs(y) > 1_000_000) return undefined;
  const sample: SkydiveSample = { id, bounds: { x, y, width, height } };
  if (readReplies && typeof reply === 'string' && reply.length <= 2000 && reply.trim()) sample.reply = reply.trim();
  return sample;
}

export function watchSkydive(
  readReplies: boolean, onSample: (sample: SkydiveSample | null) => void, onError: () => void,
): () => void {
  if (process.platform !== 'win32') return () => {};
  const windows = process.env.SystemRoot || 'C:\\Windows';
  const program = win32.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = SKYDIVE_DETECTOR + `
$parent = [Diagnostics.Process]::GetProcessById(${process.pid})
while (!$parent.HasExited) {
  $frame = [SkydiveProbe]::Sample(${readReplies ? '$true' : '$false'})
  if ($null -eq $frame) {
    [Console]::WriteLine('null')
    Start-Sleep -Milliseconds 800
  } else {
    [Console]::WriteLine((ConvertTo-Json -InputObject $frame -Depth 3 -Compress))
    Start-Sleep -Milliseconds 350
  }
}
`;
  const child = spawn(program, ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', script], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    // The accessibility helper needs Windows libraries and a compiler temp
    // directory, never the application's credentials or provider settings.
    env: {
      SystemRoot: windows, WINDIR: windows, SystemDrive: process.env.SystemDrive,
      TEMP: process.env.TEMP, TMP: process.env.TMP, USERPROFILE: process.env.USERPROFILE,
      LOCALAPPDATA: process.env.LOCALAPPDATA, ProgramFiles: process.env.ProgramFiles,
      PATH: win32.join(windows, 'System32'),
    },
  });
  let pending = '';
  let stopped = false;
  let watchdog = setTimeout(fail, 12_000);
  function stop(): void {
    if (stopped) return;
    stopped = true;
    clearTimeout(watchdog);
    child.kill();
  }
  function fail(): void {
    if (stopped) return;
    stop();
    onError();
  }
  child.on('error', fail);
  child.on('exit', fail);
  child.stdout.on('error', fail);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    if (stopped) return;
    pending += chunk;
    let end: number;
    while (!stopped && (end = pending.indexOf('\n')) >= 0) {
      const sample = parseSkydiveSample(pending.slice(0, end), readReplies);
      pending = pending.slice(end + 1);
      if (sample === undefined) return fail();
      clearTimeout(watchdog);
      watchdog = setTimeout(fail, 6_000);
      onSample(sample);
    }
    if (pending.length > 16_384) fail();
  });
  return stop;
}
