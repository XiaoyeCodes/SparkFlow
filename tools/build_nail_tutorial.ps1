param(
    [string]$SourceDirectory = 'D:\Desktop\新建文件夹 (2)',
    [string]$OutputPath = 'C:\Users\ATLAS\Documents\SparkFlow\output\高颜值美甲教程_去重排序.pptx'
)

$ErrorActionPreference = 'Stop'

function Get-Color([int]$red, [int]$green, [int]$blue) {
    return $red + ($green * 256) + ($blue * 65536)
}

function Add-Text($slide, [string]$value, [double]$left, [double]$top,
                  [double]$width, [double]$height, [double]$size,
                  [int]$color, [bool]$bold = $false) {
    $shape = $slide.Shapes.AddTextbox(1, $left, $top, $width, $height)
    $shape.TextFrame.MarginLeft = 0
    $shape.TextFrame.MarginRight = 0
    $shape.TextFrame.MarginTop = 0
    $shape.TextFrame.MarginBottom = 0
    $shape.TextFrame.TextRange.Text = $value
    $shape.TextFrame.TextRange.Font.Name = 'Microsoft YaHei'
    $shape.TextFrame.TextRange.Font.Size = $size
    $shape.TextFrame.TextRange.Font.Bold = [int]$bold
    $shape.TextFrame.TextRange.Font.Color.RGB = $color
    $shape.TextFrame.TextRange.ParagraphFormat.Alignment = 1
    return $shape
}

$images = @(Get-ChildItem -LiteralPath $SourceDirectory -File -Filter '*.jpg' |
    Where-Object { $_.Name -match '_(\d{3})_265\.jpg$' -and [int]$Matches[1] -ge 632 -and [int]$Matches[1] -le 652 } |
    Sort-Object { [int]([regex]::Match($_.Name, '_(\d{3})_265\.jpg$').Groups[1].Value) })

if ($images.Count -ne 21) {
    throw "Expected 21 individual pages (632–652), found $($images.Count)."
}

$outputDirectory = Split-Path -Parent $OutputPath
New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null

$ppt = $null
$deck = $null
try {
    $ppt = New-Object -ComObject PowerPoint.Application
    $ppt.Visible = $true
    $deck = $ppt.Presentations.Add()
    $deck.PageSetup.SlideWidth = 1080
    $deck.PageSetup.SlideHeight = 720

    $burgundy = Get-Color 73 20 25
    $muted = Get-Color 117 82 75
    $ivory = Get-Color 248 242 235
    $lineColor = Get-Color 204 184 172

    foreach ($image in $images) {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        [void]$slide.Shapes.AddPicture($image.FullName, 0, -1, 0, 0, 1080, 720)

        if ($image.Name -match '_633_') {
            # Replace the source's incorrect table of contents, retaining its
            # matching lifestyle photo on the right side of the page.
            $panel = $slide.Shapes.AddShape(1, 0, 0, 660, 720)
            $panel.Fill.ForeColor.RGB = $ivory
            $panel.Line.Visible = 0

            [void](Add-Text $slide 'N A I L  A R T  T U T O R I A L' 43 25 555 20 12 $muted)
            [void](Add-Text $slide '目录' 43 69 260 78 61 $burgundy $true)
            [void](Add-Text $slide 'CONTENTS  /  内容导航' 47 151 460 32 17 $muted)

            $items = @(
                @('03', '款式展示 · 午夜红酒'),
                @('04–05', '工具清单与材料配色'),
                @('06–08', '三款入门美甲教程'),
                @('09', '制作技巧与细节'),
                @('10–17', '进阶款式制作流程'),
                @('18–20', '人气款式进阶教程'),
                @('结束页', '温馨提示')
            )

            for ($i = 0; $i -lt $items.Count; $i++) {
                $y = 205 + ($i * 58)
                [void](Add-Text $slide $items[$i][0] 47 $y 105 31 18 $burgundy $true)
                [void](Add-Text $slide $items[$i][1] 154 $y 465 33 21 $burgundy)
                $separator = $slide.Shapes.AddLine(47, $y + 40, 620, $y + 40)
                $separator.Line.ForeColor.RGB = $lineColor
                $separator.Line.Weight = 0.7
            }

            [void](Add-Text $slide 'BEAUTY IN YOUR HANDS' 47 647 350 20 11 $muted)
            [void](Add-Text $slide '02 / 20' 994 20 75 23 14 (Get-Color 255 255 255))
        }
    }

    $deck.SaveAs($OutputPath, 24)
    Write-Output "Saved $($deck.Slides.Count) slides to $OutputPath"
}
finally {
    if ($deck -ne $null) { $deck.Close() }
    if ($ppt -ne $null) { $ppt.Quit() }
    if ($deck -ne $null) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($deck) }
    if ($ppt -ne $null) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($ppt) }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
