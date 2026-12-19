; Thêm vào trình cài đặt và gỡ cài đặt của MCRiu (electron-builder tự nạp file build/installer.nsh).
; - Khi cài đặt: gỡ lối tắt cũ "MC Panel" và "MCRiu" (đã đổi thành "MC RIU") trên Desktop và Start Menu (từ bản trước khi đổi tên).
; - Khi gỡ cài đặt: xoá khoá liên kết playit trong %LOCALAPPDATA%\playit_gg CHỈ KHI MCRiu / MC Panel
;   là bên tạo ra nó (có file đánh dấu .mcpanel-owned). playit người dùng cài riêng thì giữ nguyên.
;   Không xoá khi đang cập nhật (trình cài bản mới gọi gỡ bản cũ với ${isUpdated}).

!macro customInstall
  ; Xoá lối tắt cũ "MC Panel" trên Desktop và Start Menu (cả User và All Users)
  Delete "$DESKTOP\MC Panel.lnk"
  Delete "$SMPROGRAMS\MC Panel.lnk"
  Delete "$SMPROGRAMS\MC Panel\MC Panel.lnk"
  RMDir "$SMPROGRAMS\MC Panel"
  Delete "$DESKTOP\MCRiu.lnk"
  Delete "$SMPROGRAMS\MCRiu.lnk"
  Delete "$SMPROGRAMS\MCRiu\MCRiu.lnk"
  RMDir "$SMPROGRAMS\MCRiu"
  SetShellVarContext all
  Delete "$DESKTOP\MC Panel.lnk"
  Delete "$SMPROGRAMS\MC Panel.lnk"
  Delete "$SMPROGRAMS\MC Panel\MC Panel.lnk"
  RMDir "$SMPROGRAMS\MC Panel"
  Delete "$DESKTOP\MCRiu.lnk"
  Delete "$SMPROGRAMS\MCRiu.lnk"
  Delete "$SMPROGRAMS\MCRiu\MCRiu.lnk"
  RMDir "$SMPROGRAMS\MCRiu"
  SetShellVarContext current
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    ; Dừng playit.exe của MCRiu nếu còn chạy sót (chỉ tiến trình nằm trong thư mục cài)
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "Get-Process playit -ErrorAction SilentlyContinue | Where-Object { $$_.Path -like '$INSTDIR\*' } | Stop-Process -Force"`
    IfFileExists "$LOCALAPPDATA\playit_gg\.mcpanel-owned" 0 +2
      RMDir /r "$LOCALAPPDATA\playit_gg"
  ${endIf}
!macroend
