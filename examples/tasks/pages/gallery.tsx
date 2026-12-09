import { Image } from "borgo-framework";
import harbour from "@/images/harbour.jpg";
import mark from "@/images/mark.png";
import { pageHead } from "@/lib/head";

export const head = pageHead("Gallery · borgo tasks", "/gallery");

export default function Gallery() {
  return (
    <main className="gallery">
      <h1>Gallery</h1>
      <Image src={harbour} alt="Hills over a harbour at dusk" sizes="(min-width: 48rem) 42rem, 100vw" priority placeholder="blur" className="hero" />
      <p>Below the fold, fetched only when it comes near.</p>
      <div className="spacer" />
      <Image src={harbour} alt="The same harbour, smaller" width={320} placeholder="blur" id="lazy" />
      <Image src={mark} alt="" width={64} />
    </main>
  );
}
