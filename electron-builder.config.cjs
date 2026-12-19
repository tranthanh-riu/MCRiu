/**
 * Cấu hình electron-builder cho MCRiu.
 */

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'com.mcriu.desktop',
  productName: 'MCRiu',
  copyright: 'Copyright © 2026 MC RIU',
  asar: true,
  directories: {
    output: 'release',
    buildResources: 'build',
  },
  files: [
    'out/**/*',
    'package.json',
    '!backend/**/*',
    '!frontend/**/*',
    '!electron/**/*',
    '!data/**/*',
    '!release/**/*',
  ],
  // Icon cửa sổ + khay hệ thống: phải copy ra ngoài asar, nếu không app không tìm thấy
  // và khay hệ thống chỉ hiện ô trống.
  extraResources: [
    {
      from: 'build',
      to: 'build',
      filter: ['icon.ico', 'icon.png', 'tray.png', 'tray@*.png'],
    },
  ],
  win: {
    target: [
      {
        target: 'nsis',
        arch: ['x64'],
      },
    ],
    icon: 'build/icon.ico',
    // playit.gg agent (bản chính thức có chữ ký số, BSD-2) để mở server cho bạn bè qua Internet.
    // Gỡ MCRiu là xoá theo; khoá liên kết được dọn bởi build/installer.nsh.
    extraResources: [
      {
        from: 'vendor/playit',
        to: 'playit',
        filter: ['playit.exe', 'LICENSE.txt'],
      },
    ],
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'MC RIU',
    artifactName: 'MCRiu-Setup-${version}.${ext}',
  },
  linux: {
    target: [
      {
        target: 'AppImage',
        arch: ['x64'],
      },
    ],
    category: 'Utility',
    icon: 'build/icon.png',
    artifactName: 'MCRiu-${version}.${ext}',
  },
  publish: {
    provider: 'github',
    owner: 'tranthanh-riu',
    repo: 'MCRiu',
    releaseType: 'draft',
  },
};
