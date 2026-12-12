param(
    [string]$PresentationPath = 'C:\Users\ATLAS\Documents\SparkFlow\output\高颜值美甲教程_去重排序.pptx',
    [string]$PreviewDirectory = 'C:\Users\ATLAS\Documents\SparkFlow\output\preview'
)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Path $PreviewDirectory -Force | Out-Null
$ppt = $null
$deck = $null
try {
    $ppt = New-Object -ComObject PowerPoint.Application
    $ppt.Visible = $true
    $deck = $ppt.Presentations.Open($PresentationPath, 0, 1, 0)
    if ($deck.Slides.Count -ne 21) { throw "Unexpected slide count: $($deck.Slides.Count)" }
    if ([Math]::Abs(($deck.PageSetup.SlideWidth / $deck.PageSetup.SlideHeight) - 1.5) -gt 0.001) {
        throw 'Slide aspect ratio is not 3:2.'
    }
    foreach ($page in @(1, 2, 8, 21)) {
        $path = Join-Path $PreviewDirectory ('slide_{0:D2}.png' -f $page)
        $deck.Slides.Item($page).Export($path, 'PNG', 1536, 1024)
        if (-not (Test-Path -LiteralPath $path)) { throw "Preview failed: $path" }
    }
    Write-Output "Verified 21 slides at 3:2; previews exported to $PreviewDirectory"
}
finally {
    if ($deck -ne $null) { $deck.Close() }
    if ($ppt -ne $null) { $ppt.Quit() }
    if ($deck -ne $null) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($deck) }
    if ($ppt -ne $null) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($ppt) }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
