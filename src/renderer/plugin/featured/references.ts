import expo from './expo.plugin.json?raw';
import temporal from './temporal.plugin.json?raw';
import memory from './memory.server.json?raw';
import filesystem from './filesystem.server.json?raw';
import expoLicense from './expo-LICENSE.txt?raw';
import temporalLicense from './temporal-LICENSE.txt?raw';
import mcpLicense from './mcp-LICENSE.txt?raw';

// Reviewed, pinned metadata only. Keep the original manifest and the license from
// its own directory together. Never turn registry fields into installation inputs.
export interface FeaturedReference {
  kind: 'mcp' | 'plugin';
  name: string;
  description: string;
  original: string;
  repository: string;
  revision: string;
  manifest: string;
  author: string;
  license: string;
  licenseText: string;
  identifier: string;
  requirement: string;
}

function server(original: string, requirement: string): FeaturedReference {
  const data: { title: string; description: string; repository: { subfolder: string };
    packages: { identifier: string }[] } = JSON.parse(original);
  return {
    kind: 'mcp', name: data.title, description: data.description, original,
    repository: 'modelcontextprotocol/servers', revision: '27190e142ff46b7795382ebdb54bff916d751726',
    manifest: data.repository.subfolder + '/server.json', author: 'Model Context Protocol a Series of LF Projects, LLC.',
    license: 'Apache-2.0 / MIT · 文档 CC BY 4.0', licenseText: mcpLicense,
    identifier: data.packages[0].identifier, requirement,
  };
}

function plugin(original: string, licenseText: string): FeaturedReference {
  const data: { name: string; version: string; description: string; license: string;
    interface: { displayName: string }; author: { name: string } } = JSON.parse(original);
  return {
    kind: 'plugin', name: data.interface.displayName, description: data.description, original,
    repository: 'openai/plugins', revision: '9eb71b6f05d57134d5f7ec35875f9e6bf0338eb4',
    manifest: `plugins/${data.name}/.codex-plugin/plugin.json`, author: data.author.name,
    license: data.license, licenseText, identifier: `${data.name} · ${data.version}`,
    requirement: 'WorkDay 能识别此清单格式。导入需要完整的本地插件目录，包内文件和运行条件尚未验证。',
  };
}

export const featuredReferences: readonly FeaturedReference[] = [
  server(memory, '此服务会持久保存数据。使用前需准备本地程序，单独配置 stdio 程序的绝对路径并核对存储位置。'),
  plugin(expo, expoLicense),
  server(filesystem, '此服务可以读写文件。使用前需单独配置 stdio 程序的绝对路径，并明确指定允许访问的目录。'),
  plugin(temporal, temporalLicense),
];
