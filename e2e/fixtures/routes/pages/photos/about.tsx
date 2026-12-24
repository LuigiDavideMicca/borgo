// kept for everybody: the copy the front holds is the page's, never an interceptor's
export const revalidate = 300;

export async function loader() {
  return { text: "about the photos" };
}

export default function About({ text }: { text: string }) {
  return <h1>{text}</h1>;
}
