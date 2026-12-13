'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { NtExecutable, NtExecutableResource, Resource } = require('resedit');

// electron-builder clears OriginalFilename to "" during signAndEditResources.
// Restore complete PE VersionInfo on the unpacked executable before portable packaging.
module.exports = async function afterSign(context) {
  if (context.electronPlatformName !== 'win32') return;
  const appInfo = context.packager.appInfo;
  const productName = appInfo.productName || 'ChatGPT';
  const companyName = appInfo.companyName || 'OpenAI';
  const exeName = `${appInfo.productFilename || productName}.exe`;
  const exePath = path.join(context.appOutDir, exeName);

  const buffer = await fs.readFile(exePath);
  const executable = NtExecutable.from(buffer);
  const res = NtExecutableResource.from(executable);
  const viList = Resource.VersionInfo.fromEntries(res.entries);
  const vi = viList.length > 0 ? viList[0] : Resource.VersionInfo.createEmpty();
  const languages = vi.getAllLanguagesForStringValues();
  const lang = languages.length > 0 ? languages[0] : { lang: 0x0409, codepage: 1200 };

  vi.setStringValues(lang, {
    FileDescription: productName,
    ProductName: productName,
    InternalName: productName,
    OriginalFilename: exeName,
    CompanyName: companyName,
  });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(executable);
  await fs.writeFile(exePath, Buffer.from(executable.generate()));
};
