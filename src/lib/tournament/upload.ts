// Browser side of tournament uploads: PUT a file straight to the presigned
// R2 URL the server handed out. The bucket needs a CORS rule allowing PUT
// from the site's origin for this to work from a browser.

export async function putFile(
  url: string,
  file: Blob,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  // XHR rather than fetch: fetch can't report upload progress, and a 50 MB
  // map on a slow line wants a progress bar.
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status}).`));
    xhr.onerror = () => reject(new Error('Upload failed: the storage server could not be reached.'));
    xhr.send(file);
  });
}

export const errorText = (e: unknown): string =>
  e instanceof Error && e.message ? e.message : 'That didn’t go through. Try again.';
