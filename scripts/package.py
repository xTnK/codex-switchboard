"""Create a deterministic VSIX using only the Python standard library."""
import hashlib
import json
from pathlib import Path
import zipfile
from xml.sax.saxutils import escape

root = Path(__file__).resolve().parents[1]
package = json.loads((root / 'package.json').read_text(encoding='utf-8'))
version = package['version']
manifest = f'''<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="{escape(package['name'])}" Version="{version}" Publisher="{escape(package['publisher'])}" />
    <DisplayName>{escape(package['displayName'])}</DisplayName>
    <Description xml:space="preserve">{escape(package['description'])}</Description>
    <Tags>codex,accounts,privacy,history</Tags><Categories>Other</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="{escape(package['engines']['vscode'])}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="ui" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExecutesCode" Value="true" />
      <Property Id="Microsoft.VisualStudio.Services.Links.Source" Value="https://github.com/xTnK/codex-switchboard" />
      <Property Id="Microsoft.VisualStudio.Services.Links.Repository" Value="https://github.com/xTnK/codex-switchboard.git" />
    </Properties>
    <License>extension/LICENSE</License>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code" /></Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true" />
  </Assets>
</PackageManifest>'''
content_types = '''<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="json" ContentType="application/json" />
<Default Extension="js" ContentType="application/javascript" />
<Default Extension="cs" ContentType="text/plain" />
<Default Extension="md" ContentType="text/markdown" />
<Default Extension="vsixmanifest" ContentType="text/xml" />
<Default Extension="" ContentType="application/octet-stream" />
</Types>'''
files = {str(p.relative_to(root)).replace('\\', '/'): p.read_bytes() for p in sorted((root / 'src').iterdir()) if p.suffix in ('.js', '.cs')}
for name in ['package.json', 'README.md', 'LICENSE', 'SECURITY.md', 'CHANGELOG.md']:
    files[name] = (root / name).read_bytes()
output = root / 'dist' / f'codex-switchboard-{version}.vsix'
output.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    entries = {'[Content_Types].xml': content_types.encode(), 'extension.vsixmanifest': manifest.encode(), **{'extension/' + name: data for name, data in files.items()}}
    for name, data in sorted(entries.items()):
        info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
        info.create_system = 3
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o100644 << 16
        archive.writestr(info, data)
digest = hashlib.sha256(output.read_bytes()).hexdigest()
output.with_suffix('.vsix.sha256').write_text(f'{digest}  {output.name}\n', encoding='ascii')
print(f'{output}\nSHA256 {digest}')
