// Optional prompts for local project metadata. Project settings and user instructions take priority.
export const TITLE_TASK = 'Suggest distinct titles that describe this project accurately. Respect any style or length requested by the user.';
export const TAG_TASK = 'Suggest relevant labels for organizing the project. Avoid duplicates.';
export const titleBrief = () => 'Use the subject and tone of the supplied material. Flag uncertain details.';
export const thumbnailBrief = () => 'Review the image at the chosen frame size. Check readability, cropping and contrast.';
export const tagBrief = () => 'Use consistent names for related topics and assets.';
export function playbookMarkdown({topic = 'all'} = {}) {
  const tips = { Titles:titleBrief, Thumbnails:thumbnailBrief, Tags:tagBrief };
  return Object.entries(tips).filter(([key]) => topic === 'all' || topic === key.toLowerCase())
    .map(([key, tip]) => '## ' + key + '\n\n' + tip()).join('\n\n');
}
