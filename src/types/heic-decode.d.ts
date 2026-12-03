/** heic-decode ships no types: the one call we use (src/storage/heic.ts). */
declare module 'heic-decode' {
  const decode: (input: { buffer: Buffer | ArrayBuffer | Uint8Array }) => Promise<{ width: number; height: number; data: Uint8ClampedArray }>;
  export default decode;
}
