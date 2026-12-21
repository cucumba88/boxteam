//! Shared lists («Listas»). They live on the request server; this passes the
//! calls on with the caller's session, for the desktop app and the web.

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::db::Db;
use crate::peticiones::{has_lists, required, with_session, PetError, Who};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Item {
    pub id: i64,
    pub media_type: String,
    pub tmdb_id: i64,
    pub title: String,
    pub year: Option<i64>,
    pub poster_path: Option<String>,
    #[serde(default)]
    pub genres: Vec<i64>,
    pub added_by: Option<String>,
    pub votes: i64,
    pub voted_by_me: bool,
    #[serde(default)]
    pub voters: Vec<String>,
    #[serde(default)]
    pub can_remove: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct List {
    pub id: i64,
    pub name: String,
    pub until: Option<String>,
    pub closed: bool,
    pub created_by: Option<String>,
    pub created_at: i64,
    #[serde(default)]
    pub can_manage: bool,
    #[serde(default)]
    pub shared: bool,
    pub items: Vec<Item>,
}

/// A list as the index shows it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Card {
    pub id: i64,
    pub name: String,
    pub until: Option<String>,
    pub closed: bool,
    pub created_by: Option<String>,
    pub created_at: i64,
    pub titles: i64,
    pub votes: i64,
    #[serde(default)]
    pub posters: Vec<String>,
    #[serde(default)]
    pub people: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Index {
    pub lists: Vec<Card>,
    /// That server has a Telegram group to share them in.
    #[serde(default)]
    pub telegram: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Head {
    pub name: String,
    /// Last day, `YYYY-MM-DD`; none = open for good.
    pub until: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Title {
    pub media_type: String,
    pub tmdb_id: i64,
}

/// `None`: that server is older and has no lists.
pub async fn index(db: &Db, who: Who) -> Result<Option<Index>, PetError> {
    match with_session(db, who, Method::GET, "/api/lists", None).await {
        Err(PetError::Invalid(_)) if !has_lists(db, who).await? => Ok(None),
        other => required(other?).map(Some),
    }
}

async fn on_list(db: &Db, who: Who, method: Method, path: String, body: Option<serde_json::Value>) -> Result<List, PetError> {
    required(with_session(db, who, method, &format!("/api/lists{path}"), body).await?)
}

pub async fn get(db: &Db, who: Who, id: i64) -> Result<List, PetError> {
    on_list(db, who, Method::GET, format!("/{id}"), None).await
}

pub async fn create(db: &Db, who: Who, head: Head) -> Result<List, PetError> {
    on_list(db, who, Method::POST, String::new(), Some(json!(head))).await
}

pub async fn edit(db: &Db, who: Who, id: i64, head: Head) -> Result<List, PetError> {
    on_list(db, who, Method::POST, format!("/{id}"), Some(json!(head))).await
}

pub async fn delete(db: &Db, who: Who, id: i64) -> Result<(), PetError> {
    with_session::<serde_json::Value>(db, who, Method::DELETE, &format!("/api/lists/{id}"), None).await?;
    Ok(())
}

/// Adds the title with the caller's vote; if it is there, only votes for it.
pub async fn add(db: &Db, who: Who, id: i64, title: Title) -> Result<List, PetError> {
    on_list(db, who, Method::POST, format!("/{id}/items"), Some(json!(title))).await
}

pub async fn remove(db: &Db, who: Who, id: i64, item: i64) -> Result<List, PetError> {
    on_list(db, who, Method::DELETE, format!("/{id}/items/{item}"), None).await
}

pub async fn vote(db: &Db, who: Who, id: i64, item: i64, yes: bool) -> Result<List, PetError> {
    let method = if yes { Method::POST } else { Method::DELETE };
    on_list(db, who, method, format!("/{id}/items/{item}/vote"), None).await
}

/// Posts it in the group's Telegram.
pub async fn share(db: &Db, who: Who, id: i64) -> Result<List, PetError> {
    on_list(db, who, Method::POST, format!("/{id}/share"), None).await
}

// ── Desktop ─────────────────────────────────────────────────────────────────

type State<'a> = tauri::State<'a, Db>;

#[tauri::command]
pub async fn get_lists(db: State<'_>, account_id: Option<i64>) -> Result<Option<Index>, String> {
    Ok(index(&db, Who::new(0, account_id)).await?)
}

#[tauri::command]
pub async fn get_list(db: State<'_>, account_id: Option<i64>, id: i64) -> Result<List, String> {
    Ok(get(&db, Who::new(0, account_id), id).await?)
}

#[tauri::command]
pub async fn create_list(db: State<'_>, account_id: Option<i64>, name: String, until: Option<String>) -> Result<List, String> {
    Ok(create(&db, Who::new(0, account_id), Head { name, until }).await?)
}

#[tauri::command]
pub async fn edit_list(db: State<'_>, account_id: Option<i64>, id: i64, name: String, until: Option<String>) -> Result<List, String> {
    Ok(edit(&db, Who::new(0, account_id), id, Head { name, until }).await?)
}

#[tauri::command]
pub async fn delete_list(db: State<'_>, account_id: Option<i64>, id: i64) -> Result<(), String> {
    Ok(delete(&db, Who::new(0, account_id), id).await?)
}

#[tauri::command]
pub async fn add_to_list(db: State<'_>, account_id: Option<i64>, id: i64, media_type: String, tmdb_id: i64) -> Result<List, String> {
    Ok(add(&db, Who::new(0, account_id), id, Title { media_type, tmdb_id }).await?)
}

#[tauri::command]
pub async fn remove_from_list(db: State<'_>, account_id: Option<i64>, id: i64, item: i64) -> Result<List, String> {
    Ok(remove(&db, Who::new(0, account_id), id, item).await?)
}

#[tauri::command]
pub async fn vote_in_list(db: State<'_>, account_id: Option<i64>, id: i64, item: i64, yes: bool) -> Result<List, String> {
    Ok(vote(&db, Who::new(0, account_id), id, item, yes).await?)
}

#[tauri::command]
pub async fn share_list(db: State<'_>, account_id: Option<i64>, id: i64) -> Result<List, String> {
    Ok(share(&db, Who::new(0, account_id), id).await?)
}
