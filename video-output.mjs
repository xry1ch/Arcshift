export function saveVideoInputs(video, filenamePrefix) {
  return { video, filename_prefix: filenamePrefix, format: "mp4", "format.codec": "h264", "format.codec.encoding": "re-encode", "format.codec.encoding.crf": 10 };
}
