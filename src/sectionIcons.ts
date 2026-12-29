import {
  Activity,
  Blocks,
  Bot,
  Box,
  Code,
  Cpu,
  Database,
  FileText,
  GitBranch,
  History,
  Layers,
  LayoutGrid,
  Mountain,
  Network,
  Notebook,
  User,
  Users,
  type LucideIcon,
} from 'lucide-react';

const icons = {
  ai: Bot,
  box: Box,
  cluster: Network,
  blueprint: Blocks,
  notes: Notebook,
  programming: Code,
  architecture: Layers,
  management: Users,
  observability: Activity,
  database: Database,
  osNetwork: Cpu,
  life: Mountain,
  more: LayoutGrid,
  about: User,
  blog: FileText,
  updates: History,
  source: GitBranch,
} satisfies Record<string, LucideIcon>;

export type SectionIconName = keyof typeof icons;

const iconByPath: Record<string, SectionIconName> = {
  '/ai': 'ai',
  '/ai/infra': 'cluster',
  '/ai/engineering': 'blueprint',
  '/cloud-native': 'box',
  '/notes': 'notes',
  '/programming': 'programming',
  '/architecture': 'architecture',
  '/management': 'management',
  '/observability': 'observability',
  '/database-and-middleware': 'database',
  '/operating-systems-and-networks': 'osNetwork',
  '/life': 'life',
  '/aboutme': 'about',
  '/blog': 'blog',
  '/updates': 'updates',
};

function normalizeSectionPath(to: string): string {
  const withoutHash = to.split('#', 1)[0] ?? '';
  const withoutQuery = withoutHash.split('?', 1)[0] ?? '';
  const trimmed = withoutQuery.trim();
  if (!trimmed) {
    return '';
  }
  const withoutTrailing =
    trimmed.length > 1 && trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed;
  return withoutTrailing.toLowerCase();
}

export function sectionIconForPath(
  to: string | undefined,
): SectionIconName | undefined {
  if (!to) {
    return undefined;
  }
  return iconByPath[normalizeSectionPath(to)];
}

export function getSectionIcon(name: SectionIconName): LucideIcon {
  return icons[name];
}
