!macro customInstall
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "SerialKeystroker" '$\"$INSTDIR\Keystroker.exe$\"'
!macroend

!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "SerialKeystroker"
!macroend
