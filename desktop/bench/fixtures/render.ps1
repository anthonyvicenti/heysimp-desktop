# Re-renders every fixture page here to the JPEG the benchmark sends, at the
# size and quality of a real Screen Look (1600 px, quality 72).
# Uses headless Edge with a throwaway profile; no window opens.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
$work = Join-Path ([IO.Path]::GetTempPath()) "heysimp-fixtures-$PID"
New-Item -ItemType Directory $work | Out-Null
$codec = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
$quality = New-Object Drawing.Imaging.EncoderParameters 1
$quality.Param[0] = New-Object Drawing.Imaging.EncoderParameter ([Drawing.Imaging.Encoder]::Quality), 72L
foreach ($page in Get-ChildItem $PSScriptRoot -Filter *.html) {
  $png = Join-Path $work "$($page.BaseName).png"
  $url = ([Uri]$page.FullName).AbsoluteUri
  Start-Process $edge -Wait -WindowStyle Hidden -ArgumentList '--headless=new', '--disable-gpu', '--hide-scrollbars',
    '--force-device-scale-factor=1', "--user-data-dir=`"$work\profile`"", '--window-size=1600,900', "--screenshot=`"$png`"", "`"$url`""
  $image = [Drawing.Image]::FromFile($png)
  $image.Save((Join-Path $PSScriptRoot "$($page.BaseName).jpg"), $codec, $quality)
  "$($page.BaseName).jpg $($image.Width)x$($image.Height)"
  $image.Dispose()
}
Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
