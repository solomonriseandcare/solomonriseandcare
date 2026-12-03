// CMS registry declarations for the error pages (404, 403, 500…) rendered by
// src/middleware/errors.js. They are public pages too, so their text is editable like
// any other (§8.1). Owned by the CMS engineer.
//
// An error page must still render when the database is down, so these words go
// through the same snapshot as every page: the last cached copy, else the defaults
// below (services/cms.js loadContent). Keep the defaults sensible on their own.
// The editor shows them in the "Error messages" view (words only, no frame).

const PAGE = 'Error pages';

export const blocks = [
  {
    key: 'errors.not_found.title',
    page: PAGE,
    section: 'Page not found',
    label: 'Heading when a page does not exist',
    type: 'text',
    default: 'Page not found',
    maxLength: 80,
    required: true,
  },
  {
    key: 'errors.not_found.body',
    page: PAGE,
    section: 'Page not found',
    label: 'Explanation when a page does not exist',
    type: 'text',
    default: 'We could not find that page. It may have moved, or the link may be mistyped.',
    maxLength: 240,
    required: true,
  },
  {
    key: 'errors.forbidden.title',
    page: PAGE,
    section: 'No permission',
    label: 'Heading when someone opens a page they may not see',
    type: 'text',
    default: 'You do not have access to this page',
    maxLength: 80,
    required: true,
  },
  {
    key: 'errors.forbidden.body',
    page: PAGE,
    section: 'No permission',
    label: 'Explanation when someone opens a page they may not see',
    type: 'text',
    default: 'If you think you should, ask an SRCA administrator.',
    maxLength: 240,
    required: true,
  },
  {
    key: 'errors.form_expired.title',
    page: PAGE,
    section: 'Form expired',
    label: 'Heading when a form was open too long to be sent',
    type: 'text',
    default: 'This form has expired',
    maxLength: 80,
    required: true,
  },
  {
    key: 'errors.form_expired.body',
    page: PAGE,
    section: 'Form expired',
    label: 'Explanation when a form was open too long to be sent',
    type: 'text',
    default:
      'For your security, a form stops working after a while, so we could not send this one. Use your browser’s Back button to copy what you wrote, then reload the page and send it again.',
    maxLength: 240,
    required: true,
    help: 'Shown when someone sends a form after leaving it open for many hours, or after their browser cleared its cookies.',
  },
  {
    key: 'errors.form_expired.back',
    page: PAGE,
    section: 'Form expired',
    label: 'Button that opens the form again',
    type: 'text',
    default: 'Open the form again',
    maxLength: 40,
    required: true,
  },
  {
    key: 'errors.too_many.title',
    page: PAGE,
    section: 'Too many attempts',
    label: 'Heading when someone tries too many times',
    type: 'text',
    default: 'Too many attempts',
    maxLength: 80,
    required: true,
  },
  {
    key: 'errors.too_many.body',
    page: PAGE,
    section: 'Too many attempts',
    label: 'Explanation when someone tries too many times',
    type: 'text',
    default: 'Please wait a few minutes and try again.',
    maxLength: 240,
    required: true,
  },
  {
    key: 'errors.generic.title',
    page: PAGE,
    section: 'Something went wrong',
    label: 'Heading for any other problem',
    type: 'text',
    default: 'Something went wrong',
    maxLength: 80,
    required: true,
  },
  {
    key: 'errors.generic.body',
    page: PAGE,
    section: 'Something went wrong',
    label: 'Explanation for any other problem',
    type: 'text',
    default: 'Please try again. If it keeps happening, contact us and mention the reference below.',
    maxLength: 240,
    required: true,
  },
  {
    key: 'errors.reference_label',
    page: PAGE,
    section: 'Something went wrong',
    label: 'Words before the reference code staff use to find the problem',
    type: 'text',
    default: 'Reference:',
    maxLength: 40,
    required: true,
  },
  {
    key: 'errors.home_link',
    page: PAGE,
    section: 'All error pages',
    label: 'Button back to the home page',
    type: 'link',
    default: { label: 'Go to the home page', href: '/' },
    maxLength: 40,
    required: true,
  },
];

export const lists = [];
