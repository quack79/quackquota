; QuackQuota installer hooks for the Tauri NSIS installer.
;
; This file is included by the Tauri NSIS template before its !defines, so
; everything that references PRODUCTNAME, MAINBINARYNAME, BUNDLEID,
; STARTMENUFOLDER, etc. lives inside macros that the template expands after
; installation (NSIS_HOOK_POSTINSTALL), never in top-level functions.

!define QQ_LEGACY_UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\QuotaQuack"

; Strips surrounding double quotes and a trailing backslash from a path held
; in VAR. Uses $R9 as scratch.
!macro QQ_NORMALIZE_PATH VAR
  StrCpy $R9 "${VAR}" 1
  StrCmp $R9 '"' 0 +2
    StrCpy "${VAR}" "${VAR}" "" 1
  StrCpy $R9 "${VAR}" 1 -1
  StrCmp $R9 '"' 0 +2
    StrCpy "${VAR}" "${VAR}" -1
  StrCpy $R9 "${VAR}" 1 -1
  StrCmp $R9 "\" 0 +2
    StrCpy "${VAR}" "${VAR}" -1
!macroend

; Looks for a verified legacy QuotaQuack install in ROOT (HKCU/HKLM) and, on
; success, stores its directory in $R0 and its registry root flag in $R4
; (1 = HKCU, 2 = HKLM) and jumps to qq_legacy_found. On failure it falls
; through to the next instruction. FLAG makes the internal labels unique.
!macro QQ_TRY_LEGACY ROOT FLAG
  ReadRegStr $R1 ${ROOT} "${QQ_LEGACY_UNINSTKEY}" "DisplayName"
  ReadRegStr $R2 ${ROOT} "${QQ_LEGACY_UNINSTKEY}" "InstallLocation"
  ReadRegStr $R3 ${ROOT} "${QQ_LEGACY_UNINSTKEY}" "UninstallString"
  StrCmp "$R1$R2$R3" "" qq_legacy_fail_${FLAG}

  ; Never treat OpenUsage or another product as QuotaQuack.
  StrCmp $R1 "" qq_legacy_name_ok_${FLAG}
  StrCmp $R1 "QuotaQuack" qq_legacy_name_ok_${FLAG}
    Goto qq_legacy_fail_${FLAG}
  qq_legacy_name_ok_${FLAG}:

  ; Resolve the legacy install directory: InstallLocation first, then the
  ; uninstaller path, then the default Tauri NSIS install locations.
  StrCpy $R5 ""
  StrCmp $R2 "" 0 qq_legacy_use_installloc_${FLAG}
  StrCmp $R3 "" 0 qq_legacy_from_uninstallstr_${FLAG}
  StrCpy $R5 "$LOCALAPPDATA\QuotaQuack"
  IfFileExists "$R5\QuotaQuack.exe" qq_legacy_dir_candidate_${FLAG}
  StrCpy $R5 "$PROGRAMFILES64\QuotaQuack"
  IfFileExists "$R5\QuotaQuack.exe" qq_legacy_dir_candidate_${FLAG}
  StrCpy $R5 "$PROGRAMFILES\QuotaQuack"
  IfFileExists "$R5\QuotaQuack.exe" qq_legacy_dir_candidate_${FLAG}
  Goto qq_legacy_fail_${FLAG}

  qq_legacy_use_installloc_${FLAG}:
    StrCpy $R5 "$R2"
    Goto qq_legacy_dir_candidate_${FLAG}

  qq_legacy_from_uninstallstr_${FLAG}:
    StrCpy $R5 "$R3"
    StrCpy $R8 "$R5"
    !insertmacro QQ_NORMALIZE_PATH $R8
    ${GetParent} "$R8" $R5

  qq_legacy_dir_candidate_${FLAG}:
    !insertmacro QQ_NORMALIZE_PATH $R5
    StrCpy $R0 "$R5"

  ; Validate the directory before removing anything.
  StrCmp $R0 "" qq_legacy_fail_${FLAG}
  StrLen $R9 "$R0"
  ${If} $R9 < 4
    Goto qq_legacy_fail_${FLAG}
  ${EndIf}
  ${IfNot} ${FileExists} "$R0\QuotaQuack.exe"
    Goto qq_legacy_fail_${FLAG}
  ${EndIf}

  ; Never the new install directory (or a parent of it).
  StrCpy $R8 "$INSTDIR"
  !insertmacro QQ_NORMALIZE_PATH $R8
  StrCmp $R0 $R8 qq_legacy_fail_${FLAG}
  StrLen $R9 "$R0"
  StrCpy $R7 "$R8" $R9
  StrCmp $R7 "$R0" qq_legacy_fail_${FLAG}

  ; Never an app-data folder or a generic system location.
  StrCmp $R0 "$APPDATA" qq_legacy_fail_${FLAG}
  StrCmp $R0 "$LOCALAPPDATA" qq_legacy_fail_${FLAG}
  StrCmp $R0 "$PROFILE" qq_legacy_fail_${FLAG}
  StrCmp $R0 "$PROGRAMFILES" qq_legacy_fail_${FLAG}
  StrCmp $R0 "$PROGRAMFILES64" qq_legacy_fail_${FLAG}
  StrCmp $R0 "$WINDIR" qq_legacy_fail_${FLAG}
  StrCmp $R0 "$TEMP" qq_legacy_fail_${FLAG}
  StrCmp $R0 "$APPDATA\com.quack79.quotaquack" qq_legacy_fail_${FLAG}
  StrCmp $R0 "$APPDATA\com.quack79.quackquota" qq_legacy_fail_${FLAG}
  StrCmp $R0 "$APPDATA\com.mesomya.openusage" qq_legacy_fail_${FLAG}
  StrCmp $R0 "$LOCALAPPDATA\com.quack79.quotaquack" qq_legacy_fail_${FLAG}
  StrCmp $R0 "$LOCALAPPDATA\com.quack79.quackquota" qq_legacy_fail_${FLAG}
  StrCmp $R0 "$LOCALAPPDATA\com.mesomya.openusage" qq_legacy_fail_${FLAG}

  StrCpy $R4 ${FLAG}
  Goto qq_legacy_found
  qq_legacy_fail_${FLAG}:
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; ---------------------------------------------------------------------------
  ; 1) Retire a verified legacy QuotaQuack install and its shortcuts.
  ;    Runs for normal installs, manual upgrades and /UPDATE auto-updates.
  ;    OpenUsage and all app data are intentionally left untouched.
  ; ---------------------------------------------------------------------------
  StrCpy $R0 ""
  StrCpy $R4 0
  !insertmacro QQ_TRY_LEGACY HKCU 1
  !insertmacro QQ_TRY_LEGACY HKLM 2
  Goto qq_no_legacy

qq_legacy_found:
  ; Remember whether a verified legacy desktop shortcut existed so it can be
  ; carried over to QuackQuota after the old install is removed.
  StrCpy $R5 0
  IfFileExists "$DESKTOP\QuotaQuack.lnk" 0 qq_legacy_no_desktop_check
    !insertmacro IsShortcutTarget "$DESKTOP\QuotaQuack.lnk" "$R0\QuotaQuack.exe"
    Pop $R7
    StrCmp $R7 1 0 qq_legacy_no_desktop_check
      StrCpy $R5 1
  qq_legacy_no_desktop_check:

  ; Remove verified legacy QuotaQuack shortcuts (Start Menu root, possible
  ; Start Menu folder variant, and desktop).
  IfFileExists "$SMPROGRAMS\QuotaQuack.lnk" 0 qq_legacy_no_sm_root
    !insertmacro IsShortcutTarget "$SMPROGRAMS\QuotaQuack.lnk" "$R0\QuotaQuack.exe"
    Pop $R7
    StrCmp $R7 1 0 qq_legacy_no_sm_root
      !insertmacro UnpinShortcut "$SMPROGRAMS\QuotaQuack.lnk"
      Delete "$SMPROGRAMS\QuotaQuack.lnk"
  qq_legacy_no_sm_root:

  FindFirst $R8 $R7 "$SMPROGRAMS\QuotaQuack\*.lnk"
  IfErrors qq_legacy_sm_folder_done
  qq_legacy_sm_folder_loop:
    !insertmacro IsShortcutTarget "$SMPROGRAMS\QuotaQuack\$R7" "$R0\QuotaQuack.exe"
    Pop $R9
    StrCmp $R9 1 0 qq_legacy_sm_folder_next
      !insertmacro UnpinShortcut "$SMPROGRAMS\QuotaQuack\$R7"
      Delete "$SMPROGRAMS\QuotaQuack\$R7"
    qq_legacy_sm_folder_next:
    FindNext $R8 $R7
    StrCmp $R7 "" 0 qq_legacy_sm_folder_loop
  FindClose $R8
  RMDir "$SMPROGRAMS\QuotaQuack"
  qq_legacy_sm_folder_done:

  StrCmp $R5 1 0 qq_legacy_no_desktop_del
    !insertmacro UnpinShortcut "$DESKTOP\QuotaQuack.lnk"
    Delete "$DESKTOP\QuotaQuack.lnk"
  qq_legacy_no_desktop_del:

  ; Run the legacy uninstaller silently, without /UPDATE, so it removes its
  ; uninstall registry entry, Start Menu/desktop shortcuts and old Run value.
  ; _?= keeps it in place so ExecWait actually waits for it to finish; silent
  ; mode leaves DeleteAppDataCheckboxState at 0, so app data is kept.
  IfFileExists "$R0\uninstall.exe" 0 qq_legacy_fallback
    ClearErrors
    ExecWait '"$R0\uninstall.exe" /S _?=$R0' $R6
    IfErrors qq_legacy_fallback
    StrCmp $R6 "0" 0 qq_legacy_fallback
    ; An in-place uninstaller cannot delete itself; finish the cleanup.
    Delete "$R0\uninstall.exe"
    RMDir "$R0"
    Goto qq_legacy_done

  qq_legacy_fallback:
    ; Uninstaller missing or failed: remove only the verified legacy install
    ; files (never $INSTDIR and never any app-data folder) and its registry
    ; entry. Avoid RMDir /r on the install dir itself in case it was a shared
    ; custom folder; delete the app's own files/subfolders and remove the dir
    ; only when it is empty.
    Delete "$R0\QuotaQuack.exe"
    Delete "$R0\uninstall.exe"
    Delete "$R0\WebView2Loader.dll"
    RMDir /r "$R0\resources"
    RMDir /r "$R0\icons"
    RMDir "$R0"
    StrCmp $R4 2 0 qq_legacy_fallback_hkcu
      DeleteRegKey HKLM "${QQ_LEGACY_UNINSTKEY}"
      Goto qq_legacy_done
    qq_legacy_fallback_hkcu:
      DeleteRegKey HKCU "${QQ_LEGACY_UNINSTKEY}"
  qq_legacy_done:
  Goto qq_shortcuts

qq_no_legacy:
  StrCpy $R5 0

  ; ---------------------------------------------------------------------------
  ; 2) Ensure QuackQuota's shortcuts point at the new executable. This also
  ;    covers /UPDATE and passive installs, where the stock template skips
  ;    shortcut creation.
  ; ---------------------------------------------------------------------------
qq_shortcuts:
  ${If} $NoShortcutMode = 1
    Goto qq_shortcuts_done
  ${EndIf}

  ; Start Menu shortcut path: root of $SMPROGRAMS when no start-menu folder is
  ; configured, otherwise inside the configured/selected folder.
  StrCpy $R8 "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  !if "${STARTMENUFOLDER}" != ""
    StrCpy $R7 "$AppStartMenuFolder"
    StrCpy $R9 "$R7" 1
    StrCmp $R9 ">" qq_new_desktop ; user explicitly chose no Start Menu shortcut
    StrCmp $R7 "" 0 qq_new_start_folder
      StrCpy $R7 "${STARTMENUFOLDER}"
    qq_new_start_folder:
    StrCmp $R7 "" qq_new_start_create
      CreateDirectory "$SMPROGRAMS\$R7"
      StrCpy $R8 "$SMPROGRAMS\$R7\${PRODUCTNAME}.lnk"
  !endif
qq_new_start_create:
  CreateShortcut "$R8" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$R8"

qq_new_desktop:
  ; Carry over a verified legacy desktop shortcut to the new executable.
  ${If} $R5 = 1
    ${If} $NoShortcutMode <> 1
      CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}
qq_shortcuts_done:
!macroend
