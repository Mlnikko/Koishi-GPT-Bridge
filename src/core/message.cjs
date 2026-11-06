'use strict';

const isImage = segment => segment?.type === 'image';
const isText = segment => segment?.type === 'text';

// 提交给网页的正文：文本片段按顺序用换行连接。
// ChatGPT 的输入框把图片当作附件，无法表达「图片夹在两句文字之间」，
// 所以这里只保证文字顺序与图片顺序各自不变。
function submissionText(segments) {
  return (segments || []).filter(isText).map(segment => segment.text).join('\n').trim();
}

function imagesOf(segments) {
  return (segments || []).filter(isImage);
}

function isEmpty(segments) {
  return !(segments || []).some(segment => isImage(segment) || (isText(segment) && segment.text.trim()));
}

module.exports = { submissionText, imagesOf, isEmpty };
