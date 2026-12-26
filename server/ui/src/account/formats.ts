/** What the server accepts as a username. */
export const USERNAME = /^[a-z][a-z0-9\-_.]{0,63}$/;

/** What the server accepts as an email address, which is the same as browsers do. */
export const EMAIL =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
