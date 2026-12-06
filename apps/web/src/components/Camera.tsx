// Camera: live preview (rear camera on phones) with capture, or the phone's own camera app as a fallback.
// Photos are downscaled to max 1024 px JPEG before upload/sending to the model.
import { useEffect, useRef, useState } from 'react';

export interface Shot { base64: string; mime: string; dataUrl: string }

const MAX = 1024;

function toShot(src: CanvasImageSource, w: number, h: number): Shot {
  const k = Math.min(1, MAX / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  c.getContext('2d')!.drawImage(src, 0, 0, c.width, c.height);
  const dataUrl = c.toDataURL('image/jpeg', 0.8);
  return { dataUrl, base64: dataUrl.split(',')[1], mime: 'image/jpeg' };
}

export function Camera({ prompt, onShot, onClose }: { prompt?: string | null; onShot: (s: Shot, caption: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [shot, setShot] = useState<Shot | null>(null);
  const [caption, setCaption] = useState('');
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let s: MediaStream | null = null;
    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false })
      .then((m) => { s = m; setStream(m); if (video.current) video.current.srcObject = m; })
      .catch(() => setErr('Camera preview not available. Use "Phone camera" instead.'));
    return () => s?.getTracks().forEach((t) => t.stop());
  }, []);

  const capture = () => {
    const v = video.current!;
    if (!v.videoWidth) return;
    setShot(toShot(v, v.videoWidth, v.videoHeight));
  };
  const fromFile = (f: File) => {
    const img = new Image();
    img.onload = () => { setShot(toShot(img, img.naturalWidth, img.naturalHeight)); URL.revokeObjectURL(img.src); };
    img.src = URL.createObjectURL(f);
  };

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal cam" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <b>📷 {prompt ? `Saathi asks: ${prompt}` : 'Take a photo'}</b>
          <button className="btn small" onClick={onClose}>✕</button>
        </div>
        {err && !shot && <div className="muted">{err}</div>}
        <div className="cam-view">
          {shot ? <img src={shot.dataUrl} alt="captured" /> : <video ref={video} autoPlay playsInline muted style={{ display: stream ? 'block' : 'none' }} />}
        </div>
        {shot && <input className="input" placeholder="Optional note (e.g. belt near pulley)" value={caption} onChange={(e) => setCaption(e.target.value)} />}
        <div className="confirm-btns">
          {!shot ? (
            <>
              {stream && <button className="btn primary" onClick={capture}>Capture</button>}
              <button className="btn" onClick={() => file.current?.click()}>Phone camera / gallery</button>
            </>
          ) : (
            <>
              <button className="btn primary" onClick={() => onShot(shot, caption.trim())}>Send to Saathi</button>
              <button className="btn" onClick={() => setShot(null)}>Retake</button>
            </>
          )}
        </div>
        <input ref={file} type="file" accept="image/*" capture="environment" hidden onChange={(e) => e.target.files?.[0] && fromFile(e.target.files[0])} />
      </div>
    </div>
  );
}
