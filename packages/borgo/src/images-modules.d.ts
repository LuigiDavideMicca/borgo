// an import of an image of images/ is what the build made of it
declare module "*.jpg" {
  const image: import("./image-types").StaticImage;
  export default image;
}
declare module "*.jpeg" {
  const image: import("./image-types").StaticImage;
  export default image;
}
declare module "*.png" {
  const image: import("./image-types").StaticImage;
  export default image;
}
declare module "*.webp" {
  const image: import("./image-types").StaticImage;
  export default image;
}
declare module "*.avif" {
  const image: import("./image-types").StaticImage;
  export default image;
}
// since 2.0: a gif, still or animated
declare module "*.gif" {
  const image: import("./image-types").StaticImage;
  export default image;
}
