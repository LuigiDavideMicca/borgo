# Every module of a folder

A page that lists what a folder holds - one file per project, per question, per slide - without an import to add for each. `import.meta.glob` is Bun's own since 1.5, and both halves of borgo read it: the render on the server and the bundle of the browser.

```tsx
// pages/faq.tsx; each file of faq/ exports a `question`
const questions = import.meta.glob("../faq/*.ts", { eager: true, import: "question" }) as Record<string, string>;

export const hydrate = false; // a server page: the browser gets the list, and no file of faq/

export default function Faq() {
  return (
    <ul>
      {Object.entries(questions).map(([file, question]) => (
        <li key={file}>{question}</li>
      ))}
    </ul>
  );
}
```

The pattern is written as a string, relative to the file it stands in, because the build reads it. `eager: true` puts the modules in the page's own bundle; without it each value is a function that imports its module when called. What the pattern matches goes to the browser: keep files with a secret out of that folder. For Markdown with frontmatter there is [`content.ts`](content.md).
