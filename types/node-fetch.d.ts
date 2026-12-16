// Node 22 accepts cache on fetch. Its bundled Undici types declare it only on Request.
interface RequestInit {
  cache?: Request['cache'];
}
