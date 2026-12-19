import { describe, expect, it } from "vitest";
import {
  destinationsElsewhere,
  fillDestinations,
  resetDestinations,
  withDownloadFolder,
} from "./downloadDestinations";

const config = (base: string, movies = "", tv = "", docs = "") => ({
  download_folder: base,
  movie_destination: movies,
  tv_destination: tv,
  documentary_destination: docs,
});

describe("withDownloadFolder", () => {
  it("moves the destinations that Settings filled in and saved", () => {
    const saved = fillDestinations(config("/old"));
    expect(saved).toEqual(
      config("/old", "/old/Movies", "/old/TV Shows", "/old/Documentaries"),
    );
    expect(withDownloadFolder(saved, "/new")).toEqual(
      config("/new", "/new/Movies", "/new/TV Shows", "/new/Documentaries"),
    );
  });

  it("keeps a destination chosen by hand", () => {
    const next = withDownloadFolder(
      config("/old", "/films", "/old/TV Shows"),
      "/new",
    );
    expect(next.movie_destination).toBe("/films");
    expect(next.tv_destination).toBe("/new/TV Shows");
  });

  it("follows the folder while it is typed, cleared included", () => {
    let current = fillDestinations(config("/old"));
    for (const typed of ["/ol", "/", "", "/", "/n", "/new", "/new/"]) {
      current = withDownloadFolder(current, typed);
    }
    expect(current.movie_destination).toBe("/new/Movies");
  });

  it("matches Windows paths with either separator", () => {
    const next = withDownloadFolder(
      config("C:\\Media", "C:/Media/Movies", "C:\\Media\\TV Shows\\"),
      "D:\\Media",
    );
    expect(next.movie_destination).toBe("D:\\Media/Movies");
    expect(next.tv_destination).toBe("D:\\Media/TV Shows");
  });
});

describe("destinationsElsewhere", () => {
  it("finds the ones left behind by an older version, and resets them", () => {
    const stuck = config("/new", "/old/Movies", "/new/TV Shows", "/newer/Docs");
    const fields = destinationsElsewhere(stuck);
    expect(fields).toEqual(["movie_destination", "documentary_destination"]);
    expect(destinationsElsewhere(resetDestinations(stuck, fields))).toEqual([]);
  });

  it("says nothing without a download folder or with defaults", () => {
    expect(destinationsElsewhere(config("", "/old/Movies"))).toEqual([]);
    expect(destinationsElsewhere(config("/new"))).toEqual([]);
  });
});
