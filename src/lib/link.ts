/**
 * ME Studio を開くリンク（mestudio://open?video=<動画名>&topic=<番号>&serve=<本体の URL>）。
 * Studio はこのリンクで起動し（開いていれば前に出て）、そのカットを読み込み、本体の URL を覚える。
 * Studio の側の読み方（parseStudioLink）と同じ形にする（movie-editer-studio の src/lib/link.ts）
 */
export const STUDIO_SCHEME = 'mestudio';

export interface StudioTarget {
  /** 動画名（出力フォルダ output/<動画名>/ の名前） */
  video: string;
  /** トピックの番号（topic_XX の XX） */
  topic: number;
  /** 本体の URL（例 http://127.0.0.1:8765） */
  serve: string;
}

/** Studio を開くリンク。動画名が空・トピックが 1 以上の整数でなければ null */
export function studioLink(t: StudioTarget): string | null {
  const video = t.video.trim();
  if (!video || !Number.isInteger(t.topic) || t.topic < 1) return null;
  const q = new URLSearchParams({ video, topic: String(t.topic), serve: t.serve });
  return `${STUDIO_SCHEME}://open?${q.toString()}`;
}
