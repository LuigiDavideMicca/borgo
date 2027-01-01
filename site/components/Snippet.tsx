import { content } from "borgo-framework";

/** a block of content/snippets, coloured by the build */
export const Snippet = ({ id, copy }: { id: string; copy?: boolean }) => {
  const html = content.getEntry("snippets", id)?.html;
  if (!html) throw new Error(`content/snippets/${id}.md is not there`);
  return (
    <div className="snip" data-copy-root={copy ? "" : undefined}>
      <div dangerouslySetInnerHTML={{ __html: html }} />
      {copy && (
        <button type="button" className="copy" data-copy="">
          <span data-copy-label="">Copy</span>
        </button>
      )}
    </div>
  );
};
