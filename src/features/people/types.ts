/** Someone credited in a title. */
export interface Credit {
  id: number;
  name: string;
  /** TMDB image path ("/abc.jpg"). */
  photo: string | null;
  character: string | null;
}

export interface TitleCredits {
  /** Directors of a film, creators of a series. */
  directors: Credit[];
  cast: Credit[];
}

/** Someone with titles in the library. */
export interface Person {
  id: number;
  name: string;
  photo: string | null;
  /** Keys of `titleKey` ("movie:603"). */
  titles: string[];
  /** The search is a whole name of theirs ("cruz"), not just its start ("cru"). */
  whole: boolean;
}

/** What a click on someone carries: enough to name them at once. */
export type PersonRef = Pick<Person, "id" | "name" | "photo">;
