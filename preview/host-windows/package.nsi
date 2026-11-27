Unicode true
RequestExecutionLevel user
Name "Professor Chat Benchmark ${HOST}"
OutFile "${INSTALLER}"
InstallDir "$LOCALAPPDATA\ProfessorChatHostBenchmark\${HOST}"
SetCompressor /SOLID lzma
Page directory
Page instfiles

Section
    SetOutPath "$INSTDIR"
    File /r "${PAYLOAD}\*"
SectionEnd
