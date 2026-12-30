# Sikka — صورة إنتاج خفيفة للنقل بين أي استضافة تدعم Docker.
# الأسرار لا تدخل الصورة أبدًا: كلها متغيرات بيئة وقت التشغيل (راجع .env.example
# وdocs/launch-free.md). ملف .env مستبعد في .dockerignore.
FROM node:20-alpine

ENV NODE_ENV=production
WORKDIR /app

# التبعيات أولًا لاستغلال كاش الطبقات؛ إنتاج فقط دون devDependencies.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# كود التطبيق فقط: لا اختبارات ولا وثائق ولا .env داخل الصورة.
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node package.json ./package.json

# تشغيل بمستخدم غير root (node موجود في صورة Node الرسمية).
USER node

# الاستضافة قد تضبط PORT بنفسها؛ الافتراضي 3000 محليًا.
ENV PORT=3000
EXPOSE 3000

# فحص صحة على /health بلا أدوات إضافية (fetch مدمج في Node 20).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
