; 安装位置改成 %LOCALAPPDATA%\Programs\<应用标识>。
;
; 模板原来用 %LOCALAPPDATA%\AI7。Windows 不分大小写，那正是 0.8.2 放稿件的
; %LOCALAPPDATA%\ai7：程序会和旧稿件混在一个文件夹里，编辑手动删程序就会连旧稿件一起删掉。
; Programs\AI7 也不用，那是 0.8.2 的程序所在。

!define MUI_CUSTOMFUNCTION_GUIINIT AvoidOldLibrary

!macro MOVE_AWAY_FROM_OLD_LIBRARY
  ${If} $INSTDIR == "$LOCALAPPDATA\${PRODUCTNAME}"
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${BUNDLEID}"
  ${EndIf}
!macroend

; 借这个位置定义函数：这时产品名和标识都有了。让编辑在“选择安装位置”那一页看到的就是真的位置。
!macro NSIS_HOOK_PREFINISHPAGE
  Function AvoidOldLibrary
    !insertmacro MOVE_AWAY_FROM_OLD_LIBRARY
  FunctionEnd
!macroend

; 静默安装没有界面，在装之前再改一次。模板这时已经建好了原来那个文件夹，空着才删。
!macro NSIS_HOOK_PREINSTALL
  !insertmacro MOVE_AWAY_FROM_OLD_LIBRARY
  SetOutPath $INSTDIR
  RMDir "$LOCALAPPDATA\${PRODUCTNAME}"
!macroend
