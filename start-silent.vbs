Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
logDir = WshShell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\LinkdinAutomation"
If Not fso.FolderExists(logDir) Then fso.CreateFolder(logDir)
WshShell.Run "cmd /c cd /d """ & scriptDir & """ && node server.js > """ & logDir & "\server.log"" 2>&1", 0, False
