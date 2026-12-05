// The tournament page editor: a small Tiptap editor with a toolbar for the
// formatting the page supports (lib/tournament/rich-doc.ts): headings, bold,
// italic, lists, quotes, links and uploaded images. It edits JSON, which the
// server cleans before saving.

import { useState } from 'react';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import { safeHref } from '../../lib/tournament/rich-doc';
import { errorText, putFile } from '../../lib/tournament/upload';
import { tournamentImageUpload } from '../../server/tournament-fns';
import type { Json } from '../../lib/tournament/views';

interface Props {
  tournamentId: string;
  value: Json | null;
  onChange: (doc: Json) => void;
}

export function RichEditor({ tournamentId, value, onChange }: Props) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        codeBlock: false,
        link: { openOnClick: false, autolink: true, protocols: ['https', 'http', 'mailto'] },
      }),
      Image.configure({ inline: false }),
    ],
    content: (value as object | null) ?? '',
    immediatelyRender: false,
    onUpdate: ({ editor: e }) => onChange(e.getJSON() as Json),
  });

  return (
    <div className="rich-editor">
      {editor && <Toolbar editor={editor} tournamentId={tournamentId} />}
      <EditorContent editor={editor} className="rich-editor-body rich-doc" />
    </div>
  );
}

function Toolbar({ editor, tournamentId }: { editor: Editor; tournamentId: string }) {
  const [uploading, setUploading] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      strike: e.isActive('strike'),
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      quote: e.isActive('blockquote'),
      link: e.isActive('link'),
    }),
  });

  const button = (label: string, title: string, active: boolean, run: () => void) => (
    <button
      type="button"
      className="re-btn"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()} // keep the selection
      onClick={run}
    >
      {label}
    </button>
  );

  const setLink = () => {
    if (state.link) {
      editor.chain().focus().unsetLink().run();
      return;
    }
    const input = window.prompt('Link address (https://…)');
    if (!input) return;
    const href = safeHref(input.trim()) ?? safeHref(`https://${input.trim()}`);
    if (!href) {
      setError('That link isn’t a web address.');
      return;
    }
    setError(null);
    editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
  };

  const addImage = (file: File) => {
    setError(null);
    setUploading(0);
    void (async () => {
      try {
        const { putUrl, path } = await tournamentImageUpload({
          data: { id: tournamentId, contentType: file.type, sizeBytes: file.size },
        });
        await putFile(putUrl, file, setUploading);
        editor
          .chain()
          .focus()
          .setImage({ src: path, alt: file.name.replace(/\.[^.]+$/, '') })
          .run();
      } catch (e) {
        setError(errorText(e));
      } finally {
        setUploading(null);
      }
    })();
  };

  return (
    <div className="re-toolbar" role="toolbar" aria-label="Formatting">
      {button('H2', 'Heading', state.h2, () => editor.chain().focus().toggleHeading({ level: 2 }).run())}
      {button('H3', 'Subheading', state.h3, () => editor.chain().focus().toggleHeading({ level: 3 }).run())}
      <span className="re-sep" />
      {button('B', 'Bold', state.bold, () => editor.chain().focus().toggleBold().run())}
      {button('I', 'Italic', state.italic, () => editor.chain().focus().toggleItalic().run())}
      {button('S', 'Strikethrough', state.strike, () => editor.chain().focus().toggleStrike().run())}
      <span className="re-sep" />
      {button('• List', 'Bulleted list', state.bullet, () => editor.chain().focus().toggleBulletList().run())}
      {button('1. List', 'Numbered list', state.ordered, () =>
        editor.chain().focus().toggleOrderedList().run(),
      )}
      {button('❝', 'Quote', state.quote, () => editor.chain().focus().toggleBlockquote().run())}
      {button('―', 'Divider', false, () => editor.chain().focus().setHorizontalRule().run())}
      <span className="re-sep" />
      {button(state.link ? 'Unlink' : 'Link', state.link ? 'Remove link' : 'Add link', state.link, setLink)}
      <label className="re-btn re-file" title="Add an image (PNG, JPEG, WebP or GIF, up to 5 MB)">
        {uploading === null ? 'Image' : `${Math.round(uploading * 100)}%`}
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          disabled={uploading !== null}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) addImage(file);
          }}
        />
      </label>
      {error && <span className="re-error">{error}</span>}
    </div>
  );
}
