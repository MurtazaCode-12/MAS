import fs from 'fs';
import path from 'path';

const utilsPath = path.resolve('node_modules/next/dist/export/utils.js');
if (fs.existsSync(utilsPath)) {
  let content = fs.readFileSync(utilsPath, 'utf8');
  if (content.includes('return config.output === "export" && config.distDir !== ".next";')) {
    content = content.replace(
      'return config.output === "export" && config.distDir !== ".next";',
      'return false;'
    );
    fs.writeFileSync(utilsPath, content, 'utf8');
    console.log('[MAS] Patched next/dist/export/utils.js to ensure isolated distDir for Tauri builds.');
  }
}
