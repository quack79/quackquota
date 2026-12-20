; QuackQuota installer hooks for the Tauri NSIS installer.
;
; This file is included by the Tauri NSIS template before its !defines, so
; everything that references PRODUCTNAME, MAINBINARYNAME, BUNDLEID,
; STARTMENUFOLDER, etc. lives inside macros that the template expands after
; installation (NSIS_HOOK_POSTINSTALL), never in top-level functions.
;
; The hook is intentionally non-destructive: it never runs an uninstaller,
; removes app files/folders, or touches registry keys/Run values. It only
; creates QuackQuota shortcuts and deletes verified legacy QuotaQuack shortcuts.

; Test whether a .lnk shortcut's target executable basename is quotaquack.exe
; (the legacy v0.6.38 Cargo binary name; compared case-insensitively). Pushes
; 1 on match, 0 otherwise. Anything ambiguous is left alone. Uses the pinned
; Tauri template's IsShortcutTarget COM setup.
!macro QQ_IsLegacyQuotaQuackShortcut shortcut
  !define UniqueID ${__LINE__}
  StrCpy $3 0
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}", .r1)'
    ${If} $1 P<> 0
      ${IPersistFile::Load} $1 '("${shortcut}", ${STGM_READ})'
      System::Alloc MAX_PATH
      Pop $2
      ${IShellLink::GetPath} $0 '(.r2, ${MAX_PATH}, 0, ${SLGP_RAWPATH})'
      ; Compare only the executable basename, case-insensitively (StrCmp).
      ; A bare relative filename with no directory is treated as ambiguous.
      ${GetFileName} "$2" $4
      StrCmp $4 "quotaquack.exe" 0 qq_not_legacy_target_${UniqueID}
        StrCmp $2 "quotaquack.exe" qq_not_legacy_target_${UniqueID}
        StrCpy $3 1
      qq_not_legacy_target_${UniqueID}:
      System::Free $2
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
  Push $3
  !undef UniqueID
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Current-user shell context only: never touch all-users shortcuts.
  SetShellVarContext current

  ; ---------------------------------------------------------------------------
  ; 1) Delete legacy QuotaQuack shortcuts only when their target executable is
  ;    named quotaquack.exe. No uninstaller, files, folders, or registry keys.
  ;    Under /NS, do not delete anything: leave the user's existing launcher.
  ; ---------------------------------------------------------------------------
  StrCpy $R5 0
  StrCpy $R6 0
  ${If} $NoShortcutMode = 1
    Goto qq_shortcuts_done
  ${EndIf}

  IfFileExists "$SMPROGRAMS\QuotaQuack.lnk" 0 qq_legacy_sm_root_done
    !insertmacro QQ_IsLegacyQuotaQuackShortcut "$SMPROGRAMS\QuotaQuack.lnk"
    Pop $R1
    StrCmp $R1 1 0 qq_legacy_sm_root_done
      !insertmacro UnpinShortcut "$SMPROGRAMS\QuotaQuack.lnk"
      Delete "$SMPROGRAMS\QuotaQuack.lnk"
      StrCpy $R6 1
  qq_legacy_sm_root_done:

  ClearErrors
  FindFirst $R2 $R3 "$SMPROGRAMS\QuotaQuack\*.lnk"
  IfErrors qq_legacy_sm_folder_done
  qq_legacy_sm_folder_loop:
    !insertmacro QQ_IsLegacyQuotaQuackShortcut "$SMPROGRAMS\QuotaQuack\$R3"
    Pop $R1
    StrCmp $R1 1 0 qq_legacy_sm_folder_next
      !insertmacro UnpinShortcut "$SMPROGRAMS\QuotaQuack\$R3"
      Delete "$SMPROGRAMS\QuotaQuack\$R3"
      StrCpy $R6 1
    qq_legacy_sm_folder_next:
    FindNext $R2 $R3
    StrCmp $R3 "" 0 qq_legacy_sm_folder_loop
  FindClose $R2
  qq_legacy_sm_folder_done:

  IfFileExists "$DESKTOP\QuotaQuack.lnk" 0 qq_legacy_desktop_done
    !insertmacro QQ_IsLegacyQuotaQuackShortcut "$DESKTOP\QuotaQuack.lnk"
    Pop $R1
    StrCmp $R1 1 0 qq_legacy_desktop_done
      !insertmacro UnpinShortcut "$DESKTOP\QuotaQuack.lnk"
      Delete "$DESKTOP\QuotaQuack.lnk"
      StrCpy $R5 1
  qq_legacy_desktop_done:

  ; ---------------------------------------------------------------------------
  ; 2) Ensure QuackQuota's Start Menu shortcut exists. Leave it alone if stock
  ;    already created it, or on /UPDATE unless we just removed a verified
  ;    legacy Start Menu shortcut as part of the QuotaQuack migration.
  ; ---------------------------------------------------------------------------
  StrCpy $R8 "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  !if "${STARTMENUFOLDER}" != ""
    StrCpy $R7 "$AppStartMenuFolder"
    StrCpy $R9 "$R7" 1
    StrCmp $R9 ">" qq_new_desktop
    StrCmp $R7 "" 0 qq_new_start_folder
      StrCpy $R7 "${STARTMENUFOLDER}"
    qq_new_start_folder:
    StrCmp $R7 "" qq_new_start_check
      CreateDirectory "$SMPROGRAMS\$R7"
      StrCpy $R8 "$SMPROGRAMS\$R7\${PRODUCTNAME}.lnk"
  !endif
qq_new_start_check:
  IfFileExists "$R8" qq_new_desktop
  StrCmp $UpdateMode 1 qq_new_update_check qq_new_start_create
qq_new_update_check:
  StrCmp $R6 1 qq_new_start_create qq_new_desktop
qq_new_start_create:
  CreateShortcut "$R8" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$R8"

qq_new_desktop:
  ; Carry over a desktop shortcut only if a verified legacy one was removed.
  StrCmp $R5 1 0 qq_shortcuts_done
    CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
qq_shortcuts_done:
!macroend
