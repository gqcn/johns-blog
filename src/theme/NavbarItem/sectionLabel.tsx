import React from 'react';
import {
  Activity,
  Bot,
  Box,
  Code,
  FileText,
  GitBranch,
  History,
  Layers,
  LayoutGrid,
  Mountain,
  Network,
  Notebook,
  User,
  type LucideIcon,
} from 'lucide-react';

const icons = {
  ai: Bot,
  box: Box,
  cluster: Network,
  notes: Notebook,
  programming: Code,
  architecture: Layers,
  observability: Activity,
  life: Mountain,
  more: LayoutGrid,
  about: User,
  blog: FileText,
  updates: History,
  source: GitBranch,
} satisfies Record<string, LucideIcon>;

export type SectionIconName = keyof typeof icons;

const iconByPath: Record<string, SectionIconName> = {
  '/cloud-native': 'box',
  '/notes': 'notes',
  '/programming': 'programming',
  '/architecture': 'architecture',
  '/observability': 'observability',
  '/life': 'life',
  '/aboutme': 'about',
  '/blog': 'blog',
  '/updates': 'updates',
};

export function sectionIconForPath(
  to: string | undefined,
): SectionIconName | undefined {
  if (!to) {
    return undefined;
  }
  return iconByPath[to];
}

export function SectionLabel({
  name,
  text,
}: {
  name: SectionIconName;
  text: string;
}): JSX.Element {
  const Icon = icons[name];
  return (
    <>
      <Icon
        className="navbar-column-icon"
        size={15}
        strokeWidth={1.75}
        aria-hidden="true"
      />
      {text}
    </>
  );
}
