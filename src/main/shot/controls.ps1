# 只读取命中的控件边界。由原始窗口句柄开始，避免命中覆盖桌面的选区窗口。
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
while ($null -ne ($line = [Console]::ReadLine())) {
    $boxes = [System.Collections.Generic.List[string]]::new()
    try {
        $window, $x, $y = $line.Split(' ')
        $element = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr][long]$window)
        # 同一位置可能既有透明宿主又有实际控件，不能遇到第一个子项就停止。
        $pending = [System.Collections.Generic.Stack[object]]::new()
        $pending.Push(@($element, 0))
        $visited = 0
        while ($pending.Count -and $visited -lt 1200) {
            $element, $depth = $pending.Pop()
            if ($depth -ge 24) { continue }
            $child = $walker.GetFirstChild($element)
            while ($child -and $visited -lt 1200) {
                $visited++
                $box = $child.Current.BoundingRectangle
                if (!$box.IsEmpty -and $box.Contains([double]$x,[double]$y)) {
                    $boxes.Add( (@([int]$box.X, [int]$box.Y, [int]$box.Width, [int]$box.Height) -join ',') )
                    $pending.Push(@($child, ($depth + 1)))
                }
                $child = $walker.GetNextSibling($child)
            }
        }
    } catch {
        # 前台应用可能结束，保留已取得的父级边界。
    }
    [Console]::WriteLine(($boxes -join '|'))
}
