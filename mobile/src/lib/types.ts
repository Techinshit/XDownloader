export type MediaKind = "photo" | "video" | "gif";

export type MediaItem = {
  id: string;
  kind: MediaKind;
  url: string;
  thumb: string;
  width: number;
  height: number;
};

export type TweetCard = {
  id: string;
  url: string;
  text: string;
  authorName: string;
  authorHandle: string;
  avatar: string;
  items: MediaItem[];
  needsAuth?: boolean;
};
