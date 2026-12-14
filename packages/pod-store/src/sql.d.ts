// The store's SQL files, which the browser build bundles as text.
declare module "*.sql" {
  const text: string;
  export default text;
}
