; 安裝時加入檔案總管右鍵選單「用 8editor 開啟」，移除程式時一併清除
; 只寫入目前使用者（HKCU），不改變任何副檔名的預設開啟程式

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\*\shell\8editor" "" "用 8editor 開啟"
  WriteRegStr HKCU "Software\Classes\*\shell\8editor" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr HKCU "Software\Classes\*\shell\8editor\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\Directory\shell\8editor" "" "用 8editor 開啟資料夾"
  WriteRegStr HKCU "Software\Classes\Directory\shell\8editor" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr HKCU "Software\Classes\Directory\shell\8editor\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\8editor" "" "用 8editor 開啟此資料夾"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\8editor" "Icon" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\8editor\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%V"'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\*\shell\8editor"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\8editor"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\8editor"
!macroend
