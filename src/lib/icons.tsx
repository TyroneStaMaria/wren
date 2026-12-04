import type { LucideIcon } from 'lucide-react';
import {
  Archive,
  Book,
  BookOpen,
  BookText,
  Bookmark,
  CheckCircle2,
  Clipboard,
  Clock,
  Code,
  Copy,
  Database,
  File,
  FileCode,
  FileText,
  Files,
  Film,
  Folder,
  Globe,
  GraduationCap,
  Headphones,
  Home,
  Image,
  Inbox,
  Library,
  Mail,
  Map,
  MessageSquare,
  Mic,
  Newspaper,
  NotebookPen,
  Palette,
  Paperclip,
  PenLine,
  Presentation,
  Radio,
  Receipt,
  Scale,
  ScrollText,
  Search,
  StickyNote,
  Tag,
  Trash2,
  Tv,
  Users,
  Video,
  Award,
  Gavel,
} from 'lucide-react';

// ---------------------------------------------------------------------------
// Attachment type icons (for file sub-rows, info panel, card indicators)
// ---------------------------------------------------------------------------

type IconEntry = {
  icon: LucideIcon;
  className: string;
};

const attachmentIconMap: Record<string, IconEntry> = {
  pdf: { icon: FileText, className: 'text-muted-foreground' },
  note: { icon: StickyNote, className: 'text-muted-foreground' },
  weblink: { icon: Globe, className: 'text-muted-foreground' },
  epub: { icon: BookOpen, className: 'text-muted-foreground' },
  image: { icon: Image, className: 'text-muted-foreground' },
  video: { icon: Film, className: 'text-muted-foreground' },
  snapshot: { icon: FileCode, className: 'text-muted-foreground' },
  html: { icon: FileCode, className: 'text-muted-foreground' },
  document: { icon: FileText, className: 'text-muted-foreground' },
};

const defaultAttachmentIcon: IconEntry = {
  icon: Paperclip,
  className: 'text-muted-foreground',
};

export function getAttachmentIcon(type: string): IconEntry {
  return attachmentIconMap[type] || defaultAttachmentIcon;
}

/** Drop-in AttachmentIcon component */
export function AttachmentIcon({
  type,
  className = 'h-4 w-4',
}: {
  type: string;
  className?: string;
}) {
  const { icon: Icon, className: colorClass } = getAttachmentIcon(type);
  return <Icon className={`${className} ${colorClass} shrink-0`} />;
}

// ---------------------------------------------------------------------------
// Entry type icons (journal article, book, conference paper, legal, etc.)
// ---------------------------------------------------------------------------

const entryTypeIconMap: Record<string, LucideIcon> = {
  // Academic
  journalArticle: FileText,
  book: Book,
  bookSection: Bookmark,
  conferencePaper: Presentation,
  thesis: GraduationCap,
  report: ScrollText,
  preprint: FileText,

  // Web / Digital
  webpage: Globe,
  blogPost: Globe,
  forumPost: MessageSquare,

  // Periodicals
  magazineArticle: Newspaper,
  newspaperArticle: Newspaper,

  // Technical
  computerProgram: Code,
  dataset: Database,

  // Creative / Media
  artwork: Palette,
  film: Film,
  podcast: Mic,
  videoRecording: Video,
  audioRecording: Headphones,
  radioBroadcast: Radio,
  tvBroadcast: Tv,

  // Documents
  document: FileText,
  note: StickyNote,
  letter: Mail,
  manuscript: PenLine,
  patent: Award,

  // Legal
  statute: Scale,
  bill: Receipt,
  case: Gavel,
  hearing: Clipboard,

  // Reference
  encyclopediaArticle: Book,
  dictionaryEntry: Book,
  interview: Users,
  presentation: Presentation,
  map: Map,
};

export function getEntryTypeIcon(itemType: string): LucideIcon {
  return entryTypeIconMap[itemType] || File;
}

// ---------------------------------------------------------------------------
// Entry type display names
// ---------------------------------------------------------------------------

export const entryTypeDisplayNames: Record<string, string> = {
  journalArticle: 'Journal Article',
  book: 'Book',
  bookSection: 'Book Section',
  conferencePaper: 'Conference Paper',
  thesis: 'Thesis',
  report: 'Report',
  preprint: 'Preprint',
  webpage: 'Web Page',
  blogPost: 'Blog Post',
  forumPost: 'Forum Post',
  magazineArticle: 'Magazine Article',
  newspaperArticle: 'Newspaper Article',
  computerProgram: 'Software',
  document: 'Document',
  dataset: 'Dataset',
  patent: 'Patent',
  artwork: 'Artwork',
  film: 'Film',
  podcast: 'Podcast',
  videoRecording: 'Video Recording',
  audioRecording: 'Audio Recording',
  radioBroadcast: 'Radio Broadcast',
  tvBroadcast: 'TV Broadcast',
  note: 'Note',
  letter: 'Letter',
  manuscript: 'Manuscript',
  statute: 'Statute',
  bill: 'Bill',
  case: 'Case',
  hearing: 'Hearing',
  encyclopediaArticle: 'Encyclopedia Article',
  dictionaryEntry: 'Dictionary Entry',
  interview: 'Interview',
  presentation: 'Presentation',
  map: 'Map',
};

// ---------------------------------------------------------------------------
// Sidebar icons
// ---------------------------------------------------------------------------

export const sidebarIcons = {
  inbox: Inbox,
  reading: BookOpen,
  read: CheckCircle2,
  archive: Archive,
  notebooks: NotebookPen,
  allPapers: Library,
  allItems: Files,
  pdfs: FileText,
  notes: StickyNote,
  trash: Trash2,
  recent: Clock,
  untagged: Tag,
  duplicates: Copy,
  search: Search,
};

// ---------------------------------------------------------------------------
// Tab icons
// ---------------------------------------------------------------------------

export const tabIconMap = {
  library: Library,
  item: FileText,
  entry: BookText,
  markdown: FileText,
  parsed: ScrollText,
  search: Search,
  collection: Folder,
  welcome: Home,
};
