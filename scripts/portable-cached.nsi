SetCompressor /SOLID lzma
SetCompressorDictSize 64
CRCCheck off
WindowIcon Off
AutoCloseWindow True
ShowInstDetails nevershow
FileBufSize 64
RequestExecutionLevel ${REQUEST_EXECUTION_LEVEL}
Name "${PRODUCT_NAME}"

Function .onInit
  SetSilent silent
FunctionEnd

Section
  StrCpy $INSTDIR "$LOCALAPPDATA\${UNPACK_DIR_NAME}\Runtime\${BUILD_STAMP}"

  ; Fast path: runtime for this exact build is already extracted and verified.
  IfFileExists "$INSTDIR\.ready" 0 extract
  IfFileExists "$INSTDIR\${PRODUCT_FILENAME}.exe" launch extract

extract:
  CreateDirectory "$LOCALAPPDATA\${UNPACK_DIR_NAME}\Runtime"

  ; Prune older cached builds so disk usage stays bounded to a single runtime.
  FindFirst $1 $2 "$LOCALAPPDATA\${UNPACK_DIR_NAME}\Runtime\*"
  prune_loop:
    StrCmp $2 "" prune_done
    StrCmp $2 "." prune_next
    StrCmp $2 ".." prune_next
    StrCmp $2 "${BUILD_STAMP}" prune_next
    RMDir /r "$LOCALAPPDATA\${UNPACK_DIR_NAME}\Runtime\$2"
  prune_next:
    FindNext $1 $2
    Goto prune_loop
  prune_done:
  FindClose $1

  RMDir /r "$INSTDIR"
  SetOutPath "$INSTDIR"
  File /r "${APP_DIR_64}\*.*"

  FileOpen $3 "$INSTDIR\.ready" w
  FileWrite $3 "${BUILD_STAMP}"
  FileClose $3

launch:
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_DIR", "$EXEDIR").r0'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_FILE", "$EXEPATH").r0'
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_APP_FILENAME", "${APP_FILENAME}").r0'
  ${StdUtils.GetAllParameters} $R0 0
  SetOutPath "$EXEDIR"
  ; Hand off to the cached Electron binary and exit the stub immediately.
  Exec '"$INSTDIR\${PRODUCT_FILENAME}.exe" $R0'
SectionEnd
