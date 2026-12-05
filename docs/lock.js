(() => {
  "use strict";
  const SALT_B64 = "uI7moiEJv9q23nV93vuzOA==";
  const ITERATIONS = 600000;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  let siteKey = null;
  const urls = new Map();
  const videoUrls = [];

  async function deriveKey(password) {
    const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: fromB64(SALT_B64), iterations: ITERATIONS, hash: "SHA-256" },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt", "encrypt"]
    );
  }

  async function decryptBytes(input, key = siteKey) {
    if (!key) throw new Error("잠금이 해제되지 않았습니다.");
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (bytes.length < 28) throw new Error("암호화 파일 형식이 올바르지 않습니다.");
    const iv = bytes.subarray(0, 12);
    const ciphertext = bytes.subarray(12);
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext));
  }

  async function encryptBytes(input) {
    if (!siteKey) throw new Error("잠금이 해제되지 않았습니다.");
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, siteKey, bytes));
    const result = new Uint8Array(iv.length + encrypted.length);
    result.set(iv, 0);
    result.set(encrypted, iv.length);
    return result;
  }

  async function readEncrypted(path, key = siteKey, cache = "default") {
    if (!/^[a-zA-Z0-9_./-]+$/.test(path) || path.split("/").includes("..")) throw new Error("잘못된 파일 경로입니다.");
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const response = await fetch(new URL(`locked/${encoded}.enc`, document.baseURI), { cache });
    if (!response.ok) throw new Error(`파일을 불러오지 못했습니다: ${response.status}`);
    return decryptBytes(await response.arrayBuffer(), key);
  }

  async function assetURL(path) {
    if (!path || /^(https?:|blob:|data:)/i.test(path)) return path;
    if (!path.startsWith("media/")) return path;
    if (urls.has(path)) return urls.get(path);
    const bytes = await readEncrypted(path, siteKey, "force-cache");
    const ext = path.split(".").pop().toLowerCase();
    const mime = ext === "mp4" ? "video/mp4" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "application/octet-stream";
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    urls.set(path, url);
    if (ext === "mp4") {
      videoUrls.push(path);
      while (videoUrls.length > 2) {
        const old = videoUrls.shift();
        const oldUrl = urls.get(old);
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        urls.delete(old);
      }
    }
    return url;
  }

  function appendScript(source, label) {
    return new Promise((resolve, reject) => {
      const blobUrl = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
      const script = document.createElement("script");
      script.src = blobUrl;
      script.onload = () => { URL.revokeObjectURL(blobUrl); resolve(); };
      script.onerror = () => { URL.revokeObjectURL(blobUrl); reject(new Error(`${label}을 불러오지 못했습니다.`)); };
      document.body.appendChild(script);
    });
  }

  async function openSite(key, htmlText) {
    const [cssBytes, dataBytes, appBytes, adminBytes] = await Promise.all([
      readEncrypted("style.css", key, "no-store"),
      readEncrypted("videos.json", key, "no-store"),
      readEncrypted("app.js", key, "no-store"),
      readEncrypted("admin.js", key, "no-store"),
    ]);
    const parsed = new DOMParser().parseFromString(htmlText, "text/html");
    const data = JSON.parse(decoder.decode(dataBytes));
    siteKey = key;
    window.ProtectedSite = Object.freeze({ assetURL, decryptBytes, encryptBytes });

    for (const video of data.videos || []) {
      if (video.poster && video.poster.startsWith("media/")) video.poster = await assetURL(video.poster);
    }
    window.__ProtectedVideos = data;

    document.title = parsed.title || "보호된 사이트";
    for (const link of parsed.head.querySelectorAll('link[rel="preconnect"],link[href*="fonts.googleapis.com"],link[href*="fonts.gstatic.com"],link[rel="icon"]')) {
      document.head.appendChild(link.cloneNode(true));
    }
    const oldBody = parsed.body;
    oldBody.querySelectorAll("script").forEach((el) => el.remove());
    document.body.innerHTML = oldBody.innerHTML;
    document.getElementById("gate-css")?.remove();
    const style = document.createElement("style");
    style.textContent = decoder.decode(cssBytes);
    document.head.appendChild(style);
    await appendScript(decoder.decode(appBytes), "사이트 앱");
    await appendScript(decoder.decode(adminBytes), "관리자 기능");
  }

  const form = document.getElementById("unlock-form");
  const input = document.getElementById("site-password");
  const button = document.getElementById("unlock-button");
  const error = document.getElementById("unlock-error");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    error.hidden = true;
    button.disabled = true;
    button.textContent = "확인 중…";
    try {
      const key = await deriveKey(input.value);
      const html = decoder.decode(await readEncrypted("index.html", key, "no-store"));
      await openSite(key, html);
    } catch (err) {
      error.hidden = false;
      input.value = "";
      input.focus();
      console.warn("Password-protected site could not be opened.", err instanceof Error ? err.message : "error");
    } finally {
      button.disabled = false;
      button.textContent = "사이트 열기";
    }
  });
})();
