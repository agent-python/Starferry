package app.starferry.pocket;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;

/** Grants the Android installer read-only access to one verified APK, never to an arbitrary path. */
public final class UpdateFiles extends ContentProvider {
    static Uri uri(Context context){return Uri.parse("content://"+context.getPackageName()+".updates/verified.apk");}
    static File file(Context context){return new File(context.getCacheDir(),"starferry-verified.apk");}
    @Override public boolean onCreate(){return true;}
    private boolean matches(Uri source){return getContext()!=null&&uri(getContext()).equals(source);}
    @Override public ParcelFileDescriptor openFile(Uri source,String mode) throws FileNotFoundException {
        if(!matches(source)||!"r".equals(mode))throw new FileNotFoundException();
        return ParcelFileDescriptor.open(file(getContext()),ParcelFileDescriptor.MODE_READ_ONLY);
    }
    @Override public String getType(Uri source){return matches(source)?"application/vnd.android.package-archive":null;}
    @Override public Cursor query(Uri source,String[] projection,String selection,String[] args,String sort){
        if(!matches(source))return null;
        String[] cols=projection==null?new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE}:projection;
        MatrixCursor cursor=new MatrixCursor(cols,1);
        MatrixCursor.RowBuilder row=cursor.newRow();
        for(String key:cols){
            if(OpenableColumns.DISPLAY_NAME.equals(key))row.add("Starferry.apk");
            else if(OpenableColumns.SIZE.equals(key))row.add(file(getContext()).length());
            else row.add(null);
        }
        return cursor;
    }
    @Override public Uri insert(Uri uri,ContentValues values){throw new UnsupportedOperationException();}
    @Override public int delete(Uri uri,String where,String[] args){throw new UnsupportedOperationException();}
    @Override public int update(Uri uri,ContentValues values,String where,String[] args){throw new UnsupportedOperationException();}
}
