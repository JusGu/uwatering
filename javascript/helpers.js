// remove protocol, www, trailing slashes and www. from a url
const formatUrl = (url) => {
  return url
    .replace(/^https?:\/\/(www\.)?/, "")
    .replace(/\/$/, "")
    .replace(/^www\./, "");
};
// search for website urls within tolerance of protocol, subdomain and trailing slashes
// hostnames are case insensitive, so compare in lowercase or a fragment like
// #JUSTIN.RUN?nav=next never matches
const fuzzyMatch = (searchTerm, target) => {
  const searchTermFormatted = formatUrl(searchTerm).toLowerCase();
  const targetFormatted = formatUrl(target).toLowerCase();
  return searchTermFormatted.includes(targetFormatted) || targetFormatted.includes(searchTermFormatted);
};
export { fuzzyMatch, formatUrl };
