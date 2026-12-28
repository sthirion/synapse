export const PRESENTATION_TITLE_MAX_LENGTH = 120;
export const CONTENT_TITLE_MAX_LENGTH = 150;
export const CONTENT_BODY_MAX_LENGTH = 1000;
export const QUIZ_QUESTION_MAX_LENGTH = 200;
export const QUIZ_OPTION_MAX_LENGTH = 100;
/** A ready quiz needs this many options; a draft may hold fewer. */
export const QUIZ_MIN_OPTIONS = 2;
export const QUIZ_MAX_OPTIONS = 6;
export const QUIZ_TIME_LIMIT_MIN_SECONDS = 5;
export const QUIZ_TIME_LIMIT_MAX_SECONDS = 120;
export const QUIZ_TIME_LIMIT_DEFAULT_SECONDS = 20;
export const POLL_QUESTION_MAX_LENGTH = 200;
export const POLL_OPTION_MAX_LENGTH = 100;
/** A ready poll needs this many options; a draft may hold fewer. */
export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 8;
export const SLIDE_NOTES_MAX_LENGTH = 2000;
export const IMAGE_ALT_MAX_LENGTH = 250;
export const MAX_SLIDES_PER_PRESENTATION = 100;
export const MAX_PRESENTATIONS_PER_WORKSPACE = 1000;
export const LIBRARY_PAGE_SIZE = 50;
export const IMAGE_MAX_BYTES = 5_242_880;
export const WORKSPACE_IMAGE_QUOTA_BYTES = 209_715_200;
export const IMAGE_MAX_DIMENSION = 1920;
export const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export const JOIN_CODE_LENGTH = 6;
/** In code points, after trimming. */
export const NICKNAME_MAX_LENGTH = 24;
export const MAX_PARTICIPANTS_PER_SESSION = 500;

/** Maximum length of a slide type name in a request. */
export const SLIDE_TYPE_MAX_LENGTH = 50;
/** Maximum length of the opaque list cursor. */
export const LIBRARY_CURSOR_MAX_LENGTH = 200;
