; Included by electron-builder into the Windows setup.
; Stores the language chosen in the setup, so the app starts in that language until another one is chosen in its
; settings. $LANGUAGE is the Windows language id: 1031 = German, 1033 = English.
!macro customInstall
  FileOpen $0 "$INSTDIR\resources\installer-language" w
  FileWrite $0 "$LANGUAGE"
  FileClose $0
!macroend
