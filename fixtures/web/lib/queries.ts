// Example app queries for the fixture Studio, checked with `--queries fixtures/web`.
import { defineQuery } from 'groq';

export const postCardsQuery = defineQuery(`*[_type == "post"] | order(_createdAt desc) {
  _id,
  title,
  "slug": slug.current,
  featuredImage,
  "categories": categories[]->title
}`);

export const postQuery = defineQuery(`*[_type == "post" && slug.current == $slug][0] {
  title,
  body,
  author->{ name, avatar }
}`);

export const authorsQuery = defineQuery(`*[_type == "author"] | order(name asc) {
  _id,
  name,
  "slug": slug.current
}`);
