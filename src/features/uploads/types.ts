export interface AudioTrack {
  codec: string;
  language: string | null;
  channels: number | null;
  is_default: boolean;
  bitrate_kbps: number | null;
}

export interface SubtitleTrack {
  codec: string;
  language: string | null;
  is_default: boolean;
  is_forced: boolean;
}

export interface LocalMediaInfo {
  resolution: string | null;
  width: number | null;
  height: number | null;
  codec: string | null;
  video_bitrate_kbps: number | null;
  audio_tracks: AudioTrack[];
  languages: string[];
  hdr: string | null;
  /** Dolby Vision profile (5, 7, 8…) when the stream carries DV. */
  dv_profile?: number | null;
  /** Bits per colour sample of the video stream (8, 10, 12). */
  bit_depth?: number | null;
  /** "x265" / "x264" when the stream carries the encoder's banner. */
  video_encoder?: string | null;
  duration_secs: number | null;
  size_bytes: number;
  format: string | null;
  subtitle_tracks: SubtitleTrack[];
}

export type MediaType = "movie" | "classic" | "tv" | "classic_tv" | "documentary";

export interface UploadSuggestion {
  dest: string;
  media_type: MediaType;
  detected_title: string | null;
  detected_season: number | null;
  detected_episode: number | null;
  detected_year: number | null;
  /** Release type detected from the filename, e.g. "BDREMUX", "WEB-DL", "BDRip" */
  detected_release_type: string | null;
  detected_resolution: string | null;
  detected_codec: string | null;
  detected_audio_codec: string | null;
  /** Channel layout from the filename ("5.1"), when ffprobe is unavailable. */
  detected_audio_channels?: string | null;
  detected_languages: string[];
  detected_hdr: string | null;
  /** Sanitised FTP base folder for movies from config */
  movie_dest: string;
  /** FTP folder for classic films; empty if the server has none */
  classic_dest: string;
  /** FTP folder for classic series; empty if the server has none */
  classic_tv_dest: string;
  /** Sanitised FTP base folder for TV shows from config */
  tv_dest: string;
  /** tv_dest + resolved category subfolder (e.g. Temporadas en emision). Use this as the base for season folder uploads. */
  tv_category_dest: string;
  /** All configured FTP folder paths from the folder_types config, for dest input autocomplete. */
  folder_options: string[];
}

/** Mirrors TmdbMovie from Rust — returned by search_tmdb */
export interface TmdbMatch {
  id: number;
  imdb_id: string | null;
  title: string;
  title_en: string | null;
  release_date: string | null;
  overview: string | null;
  overview_en: string | null;
  poster_path: string | null;
  poster_path_en: string | null;
  vote_average: number | null;
  genre_ids: number[];
  /** TMDB namespace the match was searched in. Ids are only unique per
   *  namespace, so the upload's Telegram card needs it. Set on the client. */
  media_type?: "movie" | "tv";
}

export interface UploadItem {
  id: number;
  account_id?: number;
  local_path: string;
  ftp_dest_path: string;
  filename: string;
  media_title?: string;
  tmdb_id?: number;
  status: "queued" | "uploading" | "paused" | "done" | "error" | "cancelled";
  bytes_total: number;
  bytes_done: number;
  error?: string;
  added_at_ms?: number;
  started_at_ms?: number;
  completed_at_ms?: number;
  resolution?: string | null;
  hdr?: string | null;
  languages?: string[];
  codec?: string | null;
  audio_codec?: string | null;
  /** Group id linking all episodes from the same season batch upload. */
  group_id?: string | null;
  /** 0-based index of the current attempt; >0 means we are retrying. */
  attempt?: number;
  /** Maximum number of attempts before the job gives up. */
  max_attempts?: number;
  speed_bps?: number; // computed in hook
  /** The app quit while this was uploading; the next start resumes from
   *  whatever the server kept. */
  interrupted?: boolean;
  /** Same value for every episode of one show (queue mode keeps them
   *  together and moves them as a block). Absent for non-episodes. */
  series_key?: string | null;
  season?: number | null;
  episode?: number | null;
}

/** What `get_uploads` returns: the queue in order and the global pause. */
export interface UploadsSnapshot {
  items: UploadItem[];
  paused: boolean;
  /** Queue mode (Settings): one at a time, held until started. */
  queue_mode?: boolean;
}

export interface AnalysisResult {
  path: string;
  filename: string;
  info: LocalMediaInfo | null;
  error: string | null;
}
