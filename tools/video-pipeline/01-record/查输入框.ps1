. 'D:\伴学\tools\video-pipeline\01-record\ctx.ps1'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

Init-App | Out-Null
Start-Sleep -Milliseconds 600
Go 60 252 300
Start-Sleep -Milliseconds 1200

$root = [System.Windows.Automation.AutomationElement]::FromHandle($script:Main)
"root=$($root.Current.Name) rect=$($root.Current.BoundingRectangle)"

$condType = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
$edits = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condType)
"edits=$($edits.Count)"
foreach ($e in $edits) {
  $r = $e.Current.BoundingRectangle
  "  name=[$($e.Current.Name)] class=$($e.Current.ClassName) rect=$($r.X),$($r.Y),$($r.Width)x$($r.Height) focusable=$($e.Current.IsKeyboardFocusable)"
}