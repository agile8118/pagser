export namespace Uploader {
  // Uploads send the raw file bytes as the body (Content-Type: application/octet-stream,
  // or the file's own type for body images), not JSON
  export type FileBody = Blob;

  // PUT /api/pages/:id/photo
  export interface UploadPagePhotoResponse { message: string; image: string; }

  // POST /api/pages/:id/attach-files
  export interface UploadAttachFileResponse { message: string; }

  // POST /api/pages/:id/body-image
  export interface UploadBodyImageResponse { url: string; }
}
