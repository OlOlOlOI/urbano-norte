'use strict';
// Assinatura "ad-hoc" (sem certificado pago) do app do Mac.
// Sem ela, Macs com chip Apple mostram "está danificado e não pode ser aberto".
const { execFileSync } = require('child_process');
const path = require('path');

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  console.log('[adhoc-sign] assinando', app);
  // atributos extras do Finder (ex.: pasta no Desktop/iCloud) fazem o codesign recusar: "resource fork ... not allowed"
  execFileSync('xattr', ['-cr', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { stdio: 'inherit' });
};
