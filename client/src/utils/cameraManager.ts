import type { MutableRefObject } from "react";
import type { Html5Qrcode } from "html5-qrcode";

/**
 * Global Hardware Camera Stream Manager
 * Đảm bảo 100% tắt đèn LED camera trên máy tính / laptop / điện thoại
 * ngay khi người dùng bấm "Tắt Camera", đóng popup, chuyển trang hoặc đóng tab.
 */

const activeCameraStreams = new Set<MediaStream>();
let guardInstalled = false;

function stopStreamTracks(stream: MediaStream | null | undefined) {
  if (!stream) return;
  try {
    const tracks = stream.getTracks();
    tracks.forEach((track) => {
      try {
        track.enabled = false;
        track.stop();
      } catch {
        // ignore
      }
    });
  } catch {
    // ignore
  }
  activeCameraStreams.delete(stream);
}

/**
 * Gắn bộ theo dõi toàn cục lên navigator.mediaDevices.getUserMedia
 * để ghi nhận mọi MediaStream do ứng dụng hoặc thư viện (html5-qrcode) mở ra.
 */
export function installGlobalCameraGuard() {
  if (guardInstalled || typeof window === "undefined") return;
  guardInstalled = true;

  const mediaDevices = navigator?.mediaDevices;
  if (mediaDevices && typeof mediaDevices.getUserMedia === "function") {
    const originalGetUserMedia = mediaDevices.getUserMedia.bind(mediaDevices);
    mediaDevices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
      const stream = await originalGetUserMedia(constraints);
      activeCameraStreams.add(stream);
      stream.getTracks().forEach((track) => {
        track.addEventListener(
          "ended",
          () => {
            if (stream.getTracks().every((t) => t.readyState === "ended")) {
              activeCameraStreams.delete(stream);
            }
          },
          { once: true }
        );
      });
      return stream;
    };
  }

  const handlePageLeave = () => {
    forceStopAllCameraStreams();
  };
  window.addEventListener("pagehide", handlePageLeave);
  window.addEventListener("beforeunload", handlePageLeave);
}

/**
 * Giải phóng toàn bộ MediaStream & thẻ <video> đang chạy để tắt hẳn đèn phần cứng camera.
 */
export function forceStopAllCameraStreams(containerId?: string) {
  if (typeof document !== "undefined") {
    const root: Document | HTMLElement | null = containerId
      ? document.getElementById(containerId)
      : document;

    const videos = root ? root.querySelectorAll("video") : [];
    videos.forEach((video) => {
      try {
        const src = video.srcObject as MediaStream | null;
        if (src && typeof src.getTracks === "function") {
          stopStreamTracks(src);
        }
        video.pause();
        video.srcObject = null;
        video.removeAttribute("src");
        video.load();
      } catch {
        // ignore
      }
    });

    // Nếu quét theo containerId nhưng vẫn có video ẩn/mồ côi khác của camera -> dừng luôn mọi stream đã đăng ký
    if (containerId) {
      const allVideos = document.querySelectorAll("video");
      allVideos.forEach((video) => {
        try {
          const src = video.srcObject as MediaStream | null;
          if (src && typeof src.getTracks === "function") {
            stopStreamTracks(src);
            video.pause();
            video.srcObject = null;
          }
        } catch {
          // ignore
        }
      });
    }
  }

  // Dừng mọi MediaStream đã được intercept toàn cục (kể cả stream bị rò rỉ trong lúc start chưa xong)
  Array.from(activeCameraStreams).forEach((stream) => {
    stopStreamTracks(stream);
  });
  activeCameraStreams.clear();
}

/**
 * Dừng an toàn một instance Html5Qrcode và giải phóng triệt để đèn camera phần cứng.
 */
export async function stopHtml5QrcodeSafely(
  scannerRef: MutableRefObject<Html5Qrcode | null>,
  containerId?: string
) {
  const scanner = scannerRef.current;
  scannerRef.current = null;

  if (scanner) {
    try {
      if (scanner.isScanning) {
        await scanner.stop();
      }
    } catch {
      // bỏ qua lỗi nếu camera đã dừng trước đó
    }
    try {
      scanner.clear();
    } catch {
      // bỏ qua lỗi khi dọn dẹp vùng hiển thị camera
    }
  }

  forceStopAllCameraStreams(containerId);
}

