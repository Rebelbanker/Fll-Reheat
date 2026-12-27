$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = (Resolve-Path (Join-Path $scriptDir "..\..")).Path
$srcPath = Join-Path $scriptDir "Launcher.cs"
$iconPath = Join-Path $scriptDir "sf2-icon.ico"
$outExe = Join-Path $repoRoot "Play-Full-Reheat.exe"

# Locate C# compiler (.NET Framework 4.x)
$cscCandidates = @(
    "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
    "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)
$csc = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) {
    throw "Could not find csc.exe in .NET Framework v4.0.30319."
}

# Generate multi-resolution icon (32x32, 48x48, 256x256 PNG-in-ICO)
Add-Type -AssemblyName System.Drawing

function New-SF2IconBitmap {
    param([int]$Size)

    $bmp = New-Object System.Drawing.Bitmap $Size, $Size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)

    $s = [float]$Size

    # Rounded dark radar-slate badge
    $pad = $s * 0.04
    $w = $s - 2 * $pad
    $r = $s * 0.20
    $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
    $gp.AddArc($pad, $pad, $r, $r, 180, 90)
    $gp.AddArc($pad + $w - $r, $pad, $r, $r, 270, 90)
    $gp.AddArc($pad + $w - $r, $pad + $w - $r, $r, $r, 0, 90)
    $gp.AddArc($pad, $pad + $w - $r, $r, $r, 90, 90)
    $gp.CloseFigure()

    $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.PointF 0, 0),
        (New-Object System.Drawing.PointF 0, $s),
        [System.Drawing.Color]::FromArgb(255, 19, 32, 46),
        [System.Drawing.Color]::FromArgb(255, 9, 15, 22)
    )
    $g.FillPath($bgBrush, $gp)

    $borderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(220, 79, 168, 214), [Math]::Max(1.0, $s * 0.025))
    $g.DrawPath($borderPen, $gp)

    # Subtle green radar rings & crosshairs
    $cx = $s * 0.5
    $cy = $s * 0.5
    $ringPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(75, 72, 235, 130), [Math]::Max(1.0, $s * 0.015))
    foreach ($frac in @(0.24, 0.38)) {
        $rad = $s * $frac
        $g.DrawEllipse($ringPen, $cx - $rad, $cy - $rad, $rad * 2, $rad * 2)
    }
    $axisPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(45, 72, 235, 130), [Math]::Max(1.0, $s * 0.012))
    $g.DrawLine($axisPen, $s * 0.12, $cy, $s * 0.88, $cy)
    $g.DrawLine($axisPen, $cx, $s * 0.12, $cx, $s * 0.88)

    # RAF-inspired roundel accent in bottom-left
    $rCenterX = $s * 0.25
    $rCenterY = $s * 0.75
    $rOuter = $s * 0.09
    $blueBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(220, 29, 78, 168))
    $whiteBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(235, 240, 244, 248))
    $redBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(230, 210, 48, 48))
    $g.FillEllipse($blueBrush, $rCenterX - $rOuter, $rCenterY - $rOuter, $rOuter * 2, $rOuter * 2)
    $g.FillEllipse($whiteBrush, $rCenterX - $rOuter * 0.62, $rCenterY - $rOuter * 0.62, $rOuter * 1.24, $rOuter * 1.24)
    $g.FillEllipse($redBrush, $rCenterX - $rOuter * 0.30, $rCenterY - $rOuter * 0.30, $rOuter * 0.60, $rOuter * 0.60)

    # TSR-2 delta-wing jet silhouette pointing upper-right (-45 deg)
    $state = $g.Save()
    $g.TranslateTransform($cx, $cy)
    $g.RotateTransform(-45)

    $jetPoints = [System.Drawing.PointF[]]@(
        (New-Object System.Drawing.PointF ($s * 0.36), 0),                # Nose
        (New-Object System.Drawing.PointF ($s * 0.15), ($s * 0.042)),    # Forward fuselage
        (New-Object System.Drawing.PointF (-$s * 0.03), ($s * 0.050)),   # Intake / mid-body
        (New-Object System.Drawing.PointF (-$s * 0.22), ($s * 0.23)),    # Starboard delta wingtip
        (New-Object System.Drawing.PointF (-$s * 0.25), ($s * 0.055)),   # Wing trailing root
        (New-Object System.Drawing.PointF (-$s * 0.34), ($s * 0.12)),    # Tailplane
        (New-Object System.Drawing.PointF (-$s * 0.35), ($s * 0.025)),   # Exhaust
        (New-Object System.Drawing.PointF (-$s * 0.35), (-$s * 0.025)),
        (New-Object System.Drawing.PointF (-$s * 0.34), (-$s * 0.12)),
        (New-Object System.Drawing.PointF (-$s * 0.25), (-$s * 0.055)),
        (New-Object System.Drawing.PointF (-$s * 0.22), (-$s * 0.23)),   # Port delta wingtip
        (New-Object System.Drawing.PointF (-$s * 0.03), (-$s * 0.050)),
        (New-Object System.Drawing.PointF ($s * 0.15), (-$s * 0.042))
    )

    $jetBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 240, 246, 252))
    $jetPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(200, 120, 150, 175), [Math]::Max(1.0, $s * 0.014))
    $g.FillPolygon($jetBrush, $jetPoints)
    $g.DrawPolygon($jetPen, $jetPoints)

    # Canopy highlight
    $canopyBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 255, 200, 70))
    $g.FillEllipse($canopyBrush, ($s * 0.12), (-$s * 0.018), ($s * 0.10), ($s * 0.036))

    $g.Restore($state)

    $canopyBrush.Dispose()
    $jetPen.Dispose()
    $jetBrush.Dispose()
    $redBrush.Dispose()
    $whiteBrush.Dispose()
    $blueBrush.Dispose()
    $axisPen.Dispose()
    $ringPen.Dispose()
    $borderPen.Dispose()
    $bgBrush.Dispose()
    $gp.Dispose()
    $g.Dispose()

    return $bmp
}

$sizes = @(32, 48, 256)
$pngStreams = @()
foreach ($sz in $sizes) {
    $bmp = New-SF2IconBitmap -Size $sz
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngStreams += ,($ms.ToArray())
    $ms.Dispose()
    $bmp.Dispose()
}

$fs = New-Object System.IO.FileStream $iconPath, ([System.IO.FileMode]::Create)
$bw = New-Object System.IO.BinaryWriter $fs
# ICONDIR header
$bw.Write([uint16]0)             # Reserved
$bw.Write([uint16]1)             # Type = 1 (icon)
$bw.Write([uint16]$sizes.Count)  # Image count

$offset = 6 + (16 * $sizes.Count)
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $sz = $sizes[$i]
    $data = $pngStreams[$i]
    $dimByte = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
    $bw.Write($dimByte)          # Width
    $bw.Write($dimByte)          # Height
    $bw.Write([byte]0)           # Color count
    $bw.Write([byte]0)           # Reserved
    $bw.Write([uint16]1)         # Color planes
    $bw.Write([uint16]32)        # Bits per pixel
    $bw.Write([uint32]$data.Length)
    $bw.Write([uint32]$offset)
    $offset += $data.Length
}
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $bw.Write($pngStreams[$i])
}
$bw.Dispose()
$fs.Dispose()

Write-Host "Generated icon: $iconPath"

# Compile Launcher.cs -> Play-Full-Reheat.exe
& $csc /nologo /target:winexe /optimize+ /platform:anycpu `
    "/win32icon:$iconPath" `
    "/out:$outExe" `
    /r:System.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll `
    $srcPath

if ($LASTEXITCODE -ne 0) {
    throw "csc.exe compilation failed with exit code $LASTEXITCODE"
}

$exeInfo = Get-Item $outExe
Write-Host ("Built {0} ({1:N0} bytes)" -f $exeInfo.FullName, $exeInfo.Length)
