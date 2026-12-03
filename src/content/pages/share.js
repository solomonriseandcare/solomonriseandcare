// CMS registry declarations: "Help for free: share our message" (final polish R41,
// Julian's call 29). Two places use these words:
//   - the share section in the footer of every public page
//     (src/views/partials/public/footer-share.ejs, public/js/site/share.js): one button
//     per platform plus Copy link, and the honest lines about what each platform lets a
//     website do;
//   - the share page, /share (src/routes/site/share.js): the flyers, the caption, the
//     download links and the same platform lines, which is also where the buttons lead
//     without JavaScript.
//
// The share text and hashtags are CMS blocks rather than part of the share_kit setting
// because the share page shows them to visitors (house rule 12: every visible word on
// the public site is a CMS block); the Share kit panel edits them as blocks, and the
// setting keeps the rest (the link to share, the flyers, which buttons show).
//
// The footer's words are on the "Everywhere" page (Website → Header & footer); the share
// page's own words (share.*) are on "Share page", its view in the Website editor. The
// registry page follows the key's prefix (see text() below): global.share.* is
// "Everywhere", share.* is "Share page". The share text and hashtags are global.share.*
// keys, so they count as Header & footer changes, though the Share kit sends people to
// the Share page view to change them (the share page shows them too).
// No button text promises a pre-filled post: Facebook, Instagram and TikTok take no
// text from a website.

const PAGE = 'Everywhere';
const FOOTER = 'Footer: share our message';
const SHARE_PAGE = 'Share page';
// The registry page of the share page's own words (the Website editor's view "share").
const SHARE_VIEW_PAGE = 'Share page';
const PLATFORM_HELP = 'The platform’s name, shown as the button’s text.';

const text = (key, section, label, value, { maxLength = 120, required = true, help } = {}) => ({
  key,
  page: key.startsWith('share.') ? SHARE_VIEW_PAGE : PAGE,
  section,
  label,
  type: 'text',
  default: value,
  maxLength,
  required,
  ...(help ? { help } : {}),
});

/** The platforms in the order the buttons show (R41). */
export const SHARE_PLATFORMS = Object.freeze(['facebook', 'whatsapp', 'instagram', 'tiktok', 'x', 'linkedin']);

export const blocks = [
  // --- Footer section --------------------------------------------------------------
  text('global.share.heading', FOOTER, 'Heading of the share section', 'Help for free: share our message', { maxLength: 80 }),
  text('global.share.intro', FOOTER, 'Line under the share heading', 'Tell your friends and family about SRCA’s work. Sharing costs nothing.', { maxLength: 200 }),
  text('global.share.buttons_label', FOOTER, 'Name of the share buttons, read out by screen readers', 'Share SRCA’s website', { maxLength: 60 }),
  text('global.share.facebook', FOOTER, 'Button: Facebook', 'Facebook', { maxLength: 30, help: PLATFORM_HELP }),
  text('global.share.whatsapp', FOOTER, 'Button: WhatsApp', 'WhatsApp', { maxLength: 30, help: PLATFORM_HELP }),
  text('global.share.instagram', FOOTER, 'Button: Instagram', 'Instagram', { maxLength: 30, help: PLATFORM_HELP }),
  text('global.share.tiktok', FOOTER, 'Button: TikTok', 'TikTok', { maxLength: 30, help: PLATFORM_HELP }),
  text('global.share.x', FOOTER, 'Button: X', 'X', { maxLength: 30, help: PLATFORM_HELP }),
  text('global.share.linkedin', FOOTER, 'Button: LinkedIn', 'LinkedIn', { maxLength: 30, help: PLATFORM_HELP }),
  text('global.share.copy_link', FOOTER, 'Button that copies the link', 'Copy link', { maxLength: 30 }),
  text('global.share.link_copied', FOOTER, 'Message once the link is copied', 'Link copied', { maxLength: 60 }),
  text('global.share.link_label', FOOTER, 'Words before the link, when it is shown as text', 'Link to share:', { maxLength: 60, help: 'Shown when the browser can’t copy the link, so the visitor can copy it by hand.' }),

  // What each platform allows (R41's platform-limit lines).
  text('global.share.facebook_note', FOOTER, 'What the Facebook button does', 'Facebook adds the picture and title; write your own words or paste the caption.', {
    maxLength: 200,
    help: 'Facebook doesn’t let websites fill in the words of a post, so say so honestly.',
  }),
  text('global.share.linkedin_note', FOOTER, 'What the LinkedIn button does', 'LinkedIn adds the picture and title; write your own words or paste the caption.', {
    maxLength: 200,
    help: 'LinkedIn doesn’t let websites fill in the words of a post, so say so honestly.',
  }),
  text('global.share.caption_copied', FOOTER, 'Message after the phone’s share sheet (Instagram and TikTok)', 'Caption copied: paste it in your post. Instagram and TikTok don’t let websites fill in a post for you.', {
    maxLength: 200,
    help: 'Shown after the flyer goes to the phone’s share sheet, with the caption already copied.',
  }),
  text('global.share.apps_note', FOOTER, 'Why Instagram and TikTok need a download', 'Instagram and TikTok don’t let websites fill in a post for you.', { maxLength: 200 }),

  // The small window for Instagram and TikTok where the phone can't share a picture.
  text('global.share.dialog_title', FOOTER, 'Heading of the Instagram and TikTok window', 'Share on {platform}', { maxLength: 60, help: '{platform} is Instagram or TikTok.' }),
  text('global.share.dialog_steps', FOOTER, 'Steps in the Instagram and TikTok window', 'Download the flyer, copy the caption, then make a new post in {platform} and paste the caption.', {
    maxLength: 200,
    help: '{platform} is Instagram or TikTok.',
  }),
  text('global.share.download_flyer', FOOTER, 'Button that downloads the flyer', 'Download flyer', { maxLength: 40 }),
  text('global.share.copy_caption', FOOTER, 'Button that copies the caption', 'Copy caption', { maxLength: 40 }),
  text('global.share.caption_copied_short', FOOTER, 'Message once the caption is copied', 'Caption copied', { maxLength: 60 }),
  text('global.share.open_app', FOOTER, 'Link that opens the app', 'Open {platform}', { maxLength: 40, help: '{platform} is Instagram or TikTok.' }),
  text('global.share.close', FOOTER, 'Button that closes the window', 'Close', { maxLength: 20 }),

  // The words people share (edited in Website → Share kit).
  text(
    'global.share.text',
    FOOTER,
    'Share text (the caption)',
    'Solomon Rise & Care Association works with families in the Solomon Islands on school fees, clean water, safe homes and local jobs. See their work:',
    {
      maxLength: 200,
      help: 'Filled in on WhatsApp and X with the link, and offered as the caption for Facebook, Instagram and TikTok. X allows 280 characters: the words, the hashtags and the link (which X counts as 23).',
    },
  ),
  text('global.share.hashtags', FOOTER, 'Hashtags after the share text', '#SolomonIslands #SRCA', { maxLength: 60, required: false, help: 'Optional. Added after the share text, separated by spaces.' }),

  // --- The share page, /share -----------------------------------------------------
  text('share.meta.title', SHARE_PAGE, 'Page title in the browser tab', 'Share our message', { maxLength: 60, help: 'Short, so it fits in a browser tab. The site name is added after it.' }),
  text(
    'share.meta.description',
    SHARE_PAGE,
    'Short description shown in search results and link previews',
    'Flyers and words to share Solomon Rise & Care Association’s work on Facebook, WhatsApp, Instagram, TikTok, X and LinkedIn.',
    { maxLength: 160 },
  ),
  text('share.hero.title', SHARE_PAGE, 'Main heading', 'Share our message', { maxLength: 90 }),
  text(
    'share.hero.intro',
    SHARE_PAGE,
    'Introduction under the main heading',
    'Sharing SRCA’s work is free, and it helps more people hear about it. Choose a flyer, copy the caption, and post them where your friends are.',
    { maxLength: 400 },
  ),
  text('share.buttons.heading', SHARE_PAGE, 'Heading above the share buttons', 'Share the link', { maxLength: 90 }),
  text('share.flyers.heading', SHARE_PAGE, 'Heading above the flyers', 'Flyers', { maxLength: 90 }),
  text('share.flyers.intro', SHARE_PAGE, 'Line under the flyers heading', 'Download a flyer to post with the caption.', { maxLength: 200 }),
  text('share.flyers.square', SHARE_PAGE, 'Name of the square flyer', 'Square, for Instagram and Facebook posts', { maxLength: 80 }),
  text('share.flyers.tall', SHARE_PAGE, 'Name of the tall flyer', 'Tall, for TikTok and Stories', { maxLength: 80 }),
  text('share.flyers.wide', SHARE_PAGE, 'Name of the wide flyer', 'Wide, for link previews and X', { maxLength: 80 }),
  text('share.flyers.download_square', SHARE_PAGE, 'Link that downloads the square flyer', 'Download the square flyer', { maxLength: 60 }),
  text('share.flyers.download_tall', SHARE_PAGE, 'Link that downloads the tall flyer', 'Download the tall flyer', { maxLength: 60 }),
  text('share.flyers.download_wide', SHARE_PAGE, 'Link that downloads the wide flyer', 'Download the wide flyer', { maxLength: 60 }),
  // SRCA's own tagline (its Company Profile; also the end of the Home map tour).
  text('share.flyers.headline', SHARE_PAGE, 'Headline on the flyers that come with the website', 'Rising together, caring forever', {
    maxLength: 60,
    help: 'Drawn on the starting flyers with the logo and the website address. Flyers made in Website → Share kit have their own headline.',
  }),
  text('share.flyers.alt', SHARE_PAGE, 'Description of a flyer for screen readers', 'Flyer with the SRCA logo, the words “{headline}” and the website address', {
    maxLength: 200,
    help: '{headline} is the flyer’s headline.',
  }),
  text('share.caption.heading', SHARE_PAGE, 'Heading above the caption', 'Caption', { maxLength: 90 }),
  text('share.caption.intro', SHARE_PAGE, 'Line under the caption heading', 'Copy these words and paste them into your post.', { maxLength: 200 }),
  text('share.how.heading', SHARE_PAGE, 'Heading above the steps for each app', 'How to share on each app', { maxLength: 90 }),
  text('share.how.facebook', SHARE_PAGE, 'Steps for Facebook', 'Facebook: press the Facebook button. Facebook adds the picture and title; write your own words or paste the caption.', { maxLength: 300 }),
  text('share.how.whatsapp', SHARE_PAGE, 'Steps for WhatsApp', 'WhatsApp: press the WhatsApp button and choose who to send it to. The words and the link are filled in for you.', { maxLength: 300 }),
  text('share.how.x', SHARE_PAGE, 'Steps for X', 'X: press the X button. The words and the link are filled in, and you can change them before you post.', { maxLength: 300 }),
  text('share.how.linkedin', SHARE_PAGE, 'Steps for LinkedIn', 'LinkedIn: press the LinkedIn button. LinkedIn adds the picture and title; write your own words or paste the caption.', { maxLength: 300 }),
  text(
    'share.how.instagram',
    SHARE_PAGE,
    'Steps for Instagram',
    'Instagram: download the square flyer and copy the caption, then make a post in the Instagram app and paste the caption. Instagram doesn’t let websites fill in a post for you.',
    { maxLength: 300 },
  ),
  text(
    'share.how.tiktok',
    SHARE_PAGE,
    'Steps for TikTok',
    'TikTok: download the tall flyer and copy the caption, then make a post in the TikTok app and paste the caption. TikTok doesn’t let websites fill in a post for you.',
    { maxLength: 300 },
  ),
  text('share.link.heading', SHARE_PAGE, 'Heading above the link', 'Link to share', { maxLength: 90 }),
  text('share.link.intro', SHARE_PAGE, 'Line under the link heading', 'Copy this link to share it anywhere else.', { maxLength: 200 }),
];

export const lists = [];
