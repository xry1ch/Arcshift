Option Explicit
Dim shell, folder, command
If WScript.Arguments.Count = 2 Then
    If WScript.Arguments(0) = "--error" Then
        MsgBox WScript.Arguments(1), vbOKOnly + vbCritical, "Arcshift"
        WScript.Quit 1
    End If
End If
Set shell = CreateObject("WScript.Shell")
folder = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = folder
command = "node " & Chr(34) & folder & "\start.mjs" & Chr(34) & " --open --gui"
On Error Resume Next
shell.Run command, 0, False
If Err.Number <> 0 Then
    MsgBox "Could not start Arcshift. Node.js 22.4 or later is required." & vbCrLf & Err.Description, vbOKOnly + vbCritical, "Arcshift"
    WScript.Quit 1
End If
