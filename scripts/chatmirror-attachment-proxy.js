      if (method === "GET" && url.pathname === "/api/proxy/attachment") {
        if (!sessionSecret || !await isAuthenticated(request, sessionSecret)) {
          return json({ error: "Authentication required." }, 401);
        }
        const attachmentName = url.searchParams.get("attachmentName") || "";
        const filenameInput = url.searchParams.get("filename") || "attachment";
        const contentTypeInput = url.searchParams.get("contentType") || "application/octet-stream";
        const messageAttachmentPattern = /^spaces\/[A-Za-z0-9_-]+\/messages\/[A-Za-z0-9_-]+\/attachments\/[A-Za-z0-9_-]+$/;
        const mediaAttachmentPattern = /^spaces\/[A-Za-z0-9_-]+\/attachments\/[A-Za-z0-9_-]+$/;
        if (attachmentName.length > 2048 || (!messageAttachmentPattern.test(attachmentName) && !mediaAttachmentPattern.test(attachmentName))) {
          return json({ error: "Invalid attachment reference." }, 400);
        }
        const filename = filenameInput.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, "_").replace(/["\r\n]/g, "_").slice(0, 200) || "attachment";
        const requestedType = /^[\w.+-]+\/[\w.+-]+$/.test(contentTypeInput) ? contentTypeInput : "application/octet-stream";
        try {
          const accessToken = await getGoogleAccessToken(env);
          let mediaResourceName = attachmentName;
          if (messageAttachmentPattern.test(attachmentName)) {
            const encodedAttachment = attachmentName.split("/").map(encodeURIComponent).join("/");
            const metadataResponse = await fetch("https://chat.googleapis.com/v1/" + encodedAttachment, {
              headers: { Authorization: "Bearer " + accessToken }
            });
            const metadata = await metadataResponse.json().catch(() => ({}));
            if (!metadataResponse.ok) {
              console.error("Google Chat attachment metadata lookup failed:", { status: metadataResponse.status });
              return json({ error: "Google Chat could not resolve this attachment.", googleStatus: metadataResponse.status }, 502);
            }
            mediaResourceName = metadata.attachmentDataRef?.resourceName || "";
            if (!mediaResourceName) {
              return json({ error: metadata.driveDataRef ? "This attachment is stored in Google Drive." : "Google Chat did not return a media reference for this attachment." }, 422);
            }
          }
          if (!mediaAttachmentPattern.test(mediaResourceName)) {
            return json({ error: "Google Chat returned an invalid media reference." }, 502);
          }
          const encodedMedia = mediaResourceName.split("/").map(encodeURIComponent).join("/");
          const mediaUrl = new URL("https://chat.googleapis.com/v1/media/" + encodedMedia);
          mediaUrl.searchParams.set("alt", "media");
          const mediaHeaders = { Authorization: "Bearer " + accessToken };
          const range = request.headers.get("Range");
          if (range && /^bytes=\d*-\d*$/.test(range)) mediaHeaders.Range = range;
          const mediaResponse = await fetch(mediaUrl, { headers: mediaHeaders });
          if (!mediaResponse.ok) {
            console.error("Google Chat media proxy failed:", { status: mediaResponse.status });
            return json({ error: "Google Chat could not download this attachment.", googleStatus: mediaResponse.status }, 502);
          }
          const responseHeaders = new Headers({
            "Content-Type": mediaResponse.headers.get("Content-Type") || requestedType,
            "Content-Disposition": "inline; filename=\"" + filename + "\"",
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff"
          });
          for (const headerName of ["Content-Length", "Content-Range", "Accept-Ranges"]) {
            const value = mediaResponse.headers.get(headerName);
            if (value) responseHeaders.set(headerName, value);
          }
          return new Response(mediaResponse.body, { status: mediaResponse.status, headers: responseHeaders });
        } catch (error) {
          console.error("Attachment proxy failed:", String(error));
          return json({ error: "Unable to proxy this attachment." }, 502);
        }
      }
