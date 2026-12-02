@echo off
setlocal
title Pasang spacedkpoint
set "SUMBER=%~dp0"
set "TUJUAN=%LOCALAPPDATA%\spacedkpoint"

echo.
echo  Memasang spacedkpoint
echo  Tujuan: %TUJUAN%
echo.

if not exist "%SUMBER%spacedkpoint.exe" (
  echo  Berkas spacedkpoint.exe tidak ditemukan.
  echo  Letakkan "Pasang spacedkpoint.bat" di folder hasil ekstrak zip,
  echo  berdampingan dengan spacedkpoint.exe.
  echo.
  pause
  exit /b 1
)

if not exist "%TUJUAN%" mkdir "%TUJUAN%" >nul 2>&1
robocopy "%SUMBER%." "%TUJUAN%" /E /XF "Pasang spacedkpoint.bat" /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 (
  echo  Gagal menyalin berkas ke %TUJUAN%.
  echo  Pastikan aplikasi belum berjalan, lalu coba lagi.
  echo.
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$w=New-Object -ComObject WScript.Shell; $exe=Join-Path $env:LOCALAPPDATA 'spacedkpoint\spacedkpoint.exe'; $dir=Split-Path $exe; $l=$w.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'spacedkpoint.lnk')); $l.TargetPath=$exe; $l.WorkingDirectory=$dir; $l.IconLocation=$exe; $l.Save(); $m=Join-Path ([Environment]::GetFolderPath('Programs')) 'spacedkpoint.lnk'; $s=$w.CreateShortcut($m); $s.TargetPath=$exe; $s.WorkingDirectory=$dir; $s.IconLocation=$exe; $s.Save()" >nul 2>&1

echo  Selesai. Pintasan dibuat di Desktop dan menu Start.
echo  Membuka spacedkpoint...
start "" "%TUJUAN%\spacedkpoint.exe"
timeout /t 3 >nul
exit /b 0
