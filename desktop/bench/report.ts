/** One run as a single page that opens anywhere, phone included. No scripts, nothing loaded from outside. */
import type { BenchResult, ModelResult, Turn } from './run';
import { formatMetric, type Metric } from './score';

const esc = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const metric = (model: ModelResult, label: string): number | null => model.metrics.find((m) => m.label === label)?.value ?? null;

/** Models that finished, best value first. */
function ranked(models: readonly ModelResult[], label: string): ModelResult[] {
  const lower = models[0]?.metrics.find((m) => m.label === label)?.better === 'lower';
  return models.filter((m) => !m.error && metric(m, label) !== null)
    .sort((a, b) => ((metric(a, label) ?? 0) - (metric(b, label) ?? 0)) * (lower ? 1 : -1));
}

function headline(models: readonly ModelResult[]): string {
  const smart = ranked(models, 'Right answers')[0];
  const quick = ranked(models, 'First sound')[0] ?? ranked(models, 'First words')[0];
  if (!smart || !quick) return 'Local model test';
  const right = `${Math.round((metric(smart, 'Right answers') ?? 0) * 100)}%`;
  if (models.length === 1) return `${smart.name} answers ${right} correctly`;
  return smart === quick
    ? `${smart.name} is both the most accurate, at ${right}, and the quickest to speak`
    : `${smart.name} is most accurate, at ${right}. ${quick.name} speaks soonest`;
}

function waits(models: readonly ModelResult[]): string {
  const longest = Math.max(...models.map((m) => metric(m, 'First sound') ?? metric(m, 'First words') ?? 0), 0.1);
  return models.map((m) => {
    const words = metric(m, 'First words') ?? 0;
    const sound = metric(m, 'First sound') ?? words;
    const wide = (value: number) => `${((value / longest) * 100).toFixed(1)}%`;
    return `<div class="wait"><b>${esc(m.name)}</b><div class="bar"><i style="width:${wide(words)}"></i><i class="voice" style="width:${wide(sound - words)}"></i></div>
<p>${words.toFixed(2)} s to first words, ${sound.toFixed(2)} s to first sound</p></div>`;
  }).join('');
}

function table(models: readonly ModelResult[]): string {
  const labels = [...new Set(models.flatMap((m) => m.metrics.map((x) => x.label)))];
  const rows = labels.map((label) => {
    const order = ranked(models, label);
    const best = order.length > 1 ? order[0] : undefined;
    const top = best ? metric(best, label) : null;
    const cells = models.map((m) => {
      const found: Metric | undefined = m.metrics.find((x) => x.label === label);
      const text = found ? formatMetric(found) : 'No vision';
      return `<td>${top !== null && found?.value === top ? `<strong>${text}</strong>` : text}</td>`;
    }).join('');
    return `<tr><th>${esc(label)}</th>${cells}</tr>`;
  }).join('');
  return `<div class="scroll"><table><thead><tr><th></th>${models.map((m) => `<th>${esc(m.name)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

const failures = (turn: Turn): string[] => [
  ...(turn.correct === false ? [turn.kind === 'look' ? 'missed what is on screen' : 'wrong answer'] : []),
  ...turn.style.filter((c) => !c.pass).map((c) => `rule broken: ${c.name}`),
];

function replies(turns: readonly Turn[]): string {
  return turns.map((t) => {
    const wrong = failures(t);
    return `<li><b>${esc(t.asked)}</b><p>${esc(t.reply)}</p>${wrong.length ? `<p class="bad">${esc(wrong.join(', '))}</p>` : ''}</li>`;
  }).join('');
}

function misses(model: ModelResult): string {
  // The same miss in every round is one problem: show it once, with how often it happened.
  const groups = new Map<string, Turn[]>();
  for (const turn of model.turns.filter((t) => failures(t).length)) groups.set(turn.asked, [...(groups.get(turn.asked) ?? []), turn]);
  const items = [...groups.values()].sort((a, b) => b.length - a.length).map((turns) => {
    const all = model.turns.filter((t) => t.asked === turns[0]?.asked).length;
    const why = [...new Set(turns.flatMap(failures))].join(', ');
    return `<li><b>${esc(turns[0]?.asked ?? '')}</b><p>${esc(turns[0]?.reply ?? '')}</p><p class="bad">${turns.length} of ${all} tries: ${esc(why)}</p></li>`;
  }).join('');
  return `<h3>${esc(model.name)}</h3>
${model.error ? `<p class="bad">Stopped early: ${esc(model.error)}</p>` : ''}
${model.regressions.length ? `<p class="bad">Worse than the last run. ${esc(model.regressions.join('; '))}</p>` : ''}
${items ? `<ul>${items}</ul>` : '<p>Nothing failed.</p>'}
<details><summary>All ${model.turns.length} replies</summary><ul>${replies(model.turns)}</ul></details>`;
}

export function renderReport(result: BenchResult): string {
  const { machine, models, voice } = result;
  const when = new Date(result.at).toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short' });
  const title = 'HeySimp local model test';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<meta name="claude:search" content="Benchmark report comparing local AI models inside the HeySimp desktop app. Shows bars for how long each model takes to show words and to speak, a table of speed, accuracy, vision and memory, and the replies that failed a check.">
<meta name="viewport" content="width=device-width">
<style>
:root{color-scheme:light dark;--bg:light-dark(#ffe3dc,#1c1512);--ink:light-dark(#1a1817,#f6e9e4);--teal:light-dark(#0d7680,#4fb9c2);--claret:light-dark(#990f3d,#ff8fae);--line:light-dark(#d9b8af,#4a3a34)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 "Libre Franklin","Segoe UI",system-ui,sans-serif;overflow-x:clip}
main{max-width:1000px;margin:auto;padding:clamp(24px,5vw,56px) max(5vw,16px)}
h1{font-size:clamp(32px,5.5vw,50px);line-height:1.05;margin:0 0 14px;font-weight:800;text-wrap:balance}
h2{font-size:25px;line-height:1.15;margin:48px 0 14px}h3{font-size:19px;margin:28px 0 8px}p{margin:4px 0;max-width:68ch}
.wait{margin:18px 0}.wait b{font-size:19px}.bar{display:flex;height:46px;margin:6px 0}.bar i{background:var(--teal)}.bar .voice{background:var(--claret)}
.teal{color:var(--teal);font-weight:700}.claret,.bad{color:var(--claret);font-weight:600}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:9px 14px 9px 0;border-bottom:1px solid var(--line)}tbody th{font-weight:400}td strong{color:var(--teal)}
ul{list-style:none;padding:0;margin:0}li{border-top:1px solid var(--line);padding:12px 0;overflow-wrap:anywhere}
summary{cursor:pointer;padding:12px 0;font-weight:600}
</style></head><body><main>
<h1>${esc(headline(models))}</h1>
<p>${esc(when)}, ${esc(machine.gpu)}, ${esc(machine.cpu)}, ${machine.ramGb} GB of memory. Each question was asked ${result.repeats} ${result.repeats === 1 ? 'time' : 'times'}.${result.cpuOnly ? ' The graphics card was switched off.' : ''}${result.condition ? ` Running at the same time: ${esc(result.condition)}.` : ''}${machine.vramBusyGb === null ? '' : ` Other apps were already using ${machine.vramBusyGb.toFixed(1)} GB of graphics memory.`}</p>
<h2>How long you wait for a reply</h2>
<p>The <span class="teal">model</span> writes its first words, then the <span class="claret">voice</span> has to get its first sentence ready.</p>
${waits(models)}
<h2>Side by side</h2>
${table(models)}
<h2>What went wrong</h2>
${models.map(misses).join('')}
${voice ? `<h2>The voice</h2><p>Whisper listened to the voice and understood ${formatMetric(voice.metrics.find((m) => m.label === 'Words understood') ?? { value: null, unit: '%' })} of the words. A mistake here can be either one's fault.</p>
<ul>${voice.lines.map((l) => `<li><b>${esc(l.text)}</b><p>Heard: ${esc(l.heard)}</p><p>${l.seconds.toFixed(2)} s to make ${l.audioSeconds.toFixed(1)} s of speech</p></li>`).join('')}</ul>` : ''}
</main></body></html>
`;
}
