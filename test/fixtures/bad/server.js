import express from "express";
const secret = process.env.SESSION_SECRET;
express().listen(3000);
