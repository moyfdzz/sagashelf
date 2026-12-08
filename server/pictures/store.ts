/**
 * Where uploaded profile pictures live (SAG-329, ADR-084): an R2 bucket whose custom domain serves
 * them straight through the Cloudflare cache of our zone, never through the Worker. Cloudflare's
 * CSAM Scanning Tool hashes what enters that cache, so a picture there is compared with the lists of
 * known material; one on `img.clerk.com` is in Clerk's zone and is not.
 */

/** What this needs of the bucket: writing and deleting one file. */
type PictureBucket = Pick<R2Bucket, "put" | "delete">;

export type PictureStore = {
  bucket: PictureBucket;
  /** The origin of the custom domain of the bucket, such as `https://img.sagashelf.app`. */
  origin: string;
};

/**
 * One day in the cache of Cloudflare and of the browser. Every picture gets a new name, so a new one
 * is seen at once; a deleted one can still be opened for up to a day, only by whoever has its exact
 * address, since no page links it any more.
 */
const pictureCacheControl = "public, max-age=86400";

/** A new name for every picture: random, so nobody can guess the address of another one. */
const newPictureKey = () => `p/${crypto.randomUUID()}.jpg`;

/** The address a page shows for a file of the bucket. */
const pictureUrl = (store: PictureStore, key: string) =>
  `${store.origin}/${key}`;

/**
 * Saves a JPEG that was already checked, under a new name, with what the cache needs: its type and
 * a public `Cache-Control`. A response the cache does not keep is not scanned.
 */
export async function savePicture(
  store: PictureStore,
  bytes: Uint8Array,
): Promise<{ key: string; url: string }> {
  const key = newPictureKey();
  await store.bucket.put(key, bytes, {
    httpMetadata: {
      contentType: "image/jpeg",
      cacheControl: pictureCacheControl,
    },
  });
  return { key, url: pictureUrl(store, key) };
}

/**
 * Deletes a file and never throws: a file left behind is not linked by any page, and the change the
 * person or the administrator asked for already happened. The log says so, with the name only.
 */
export async function deletePicture(
  store: PictureStore,
  key: string,
): Promise<void> {
  try {
    await store.bucket.delete(key);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "picture.delete_failed",
        key,
        error: (error as Error).name,
      }),
    );
  }
}
