package dev.openclank.companion;

import android.content.Context;
import android.graphics.Bitmap;
import com.googlecode.tesseract.android.TessBaseAPI;
import java.io.*;
import java.nio.file.*;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;

/** No image cache, network or persistent OCR output. */
final class LocalOcr {
    static final ExecutorService worker = Executors.newSingleThreadExecutor();

    static String read(Context context, Bitmap image) throws IOException {
        File root = new File(context.getNoBackupFilesDir(), "ocr-fast-1");
        File dir = new File(root, "tessdata");
        File model = new File(dir, "eng.traineddata");
        if (!model.isFile()) {
            Files.createDirectories(dir.toPath());
            Path tmp = dir.toPath().resolve("model.part");
            try (InputStream in = context.getAssets().open(model.getName())) {
                Files.copy(in, tmp, StandardCopyOption.REPLACE_EXISTING);
                Files.move(tmp, model.toPath(), StandardCopyOption.ATOMIC_MOVE);
            }
        }
        TessBaseAPI api = new TessBaseAPI();
        try {
            if (!api.init(root.getPath(), "eng")) throw new IOException();
            int w=image.getWidth(), h=image.getHeight();
            byte[] pixels=ink(image,w,h);
            api.setPageSegMode(TessBaseAPI.PageSegMode.PSM_SPARSE_TEXT);
            api.setImage(pixels,w,h,1,w);
            String result = api.getUTF8Text();
            if (result==null || result.isBlank()) {
                api.setPageSegMode(TessBaseAPI.PageSegMode.PSM_SINGLE_BLOCK);
                api.setImage(image);
                result=api.getUTF8Text();
            }
            return result == null ? "" : result.trim().replaceAll("\n{2,}","\n");
        } finally {
            api.recycle();
        }
    }

    // Normalize each patch separately so dark panels and pale buttons can coexist.
    // Remove long rules before segmentation. Tesseract ignores text inside frames.
    private static byte[] ink(Bitmap image,int w,int h) {
        int[] row=new int[w];
        byte[] gray=new byte[w*h];
        for (int y=0;y<h;y++) {
            image.getPixels(row,0,w,0,y,w,1);
            for (int x=0;x<w;x++) {
                int c=row[x];
                gray[y*w+x]=(byte)((77*((c>>16)&255)+150*((c>>8)&255)+29*(c&255))>>8);
            }
        }
        int[] bins=new int[32];
        for (int y=0;y<h;y+=24) for (int x=0;x<w;x+=160) {
            int bottom=Math.min(y+24,h), right=Math.min(x+160,w);
            java.util.Arrays.fill(bins,0);
            int peak=0;
            for (int j=y;j<bottom;j++) for(int i=j*w+x;i<j*w+right;i++) {
                int bin=(gray[i]&255)>>3;
                if (++bins[bin]>bins[peak]) peak=bin;
            }
            int bg=peak*8+4;
            for (int j=y;j<bottom;j++) for(int i=j*w+x;i<j*w+right;i++) {
                int value=gray[i]&255;
                boolean mark=bg>=128 ? value<bg-65 : value>bg+65;
                gray[i]=mark ? 0 : (byte)255;
            }
        }
        // Flood a connected mark once, keeping a bounded queue reused for each mark.
        int[] queue=new int[w*h];
        for (int k=0;k<gray.length;k++) {
            if (gray[k]!=0) continue;
            int n=1,min=k%w,max=min;
            queue[0]=k;
            gray[k]=1;
            for (int q=0;q<n;q++) {
                int pos=queue[q], col=pos%w;
                min=Math.min(min,col); max=Math.max(max,col);
                if (col>0 && gray[pos-1]==0) { gray[pos-1]=1; queue[n++]=pos-1; }
                if (col+1<w && gray[pos+1]==0) { gray[pos+1]=1; queue[n++]=pos+1; }
                if (pos>=w && gray[pos-w]==0) { gray[pos-w]=1; queue[n++]=pos-w; }
                if (pos+w<gray.length && gray[pos+w]==0) { gray[pos+w]=1; queue[n++]=pos+w; }
            }
            if (max-min>Math.max(w/3,120) || n<3)
                for(int q=0;q<n;q++) gray[queue[q]]=(byte)255;
        }
        return gray;
    }
}
