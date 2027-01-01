// Offline, non-elevating upgrade for the published Starferry 1.5.2 to 1.5.4 kits.
// No network, shell, subprocesses, configuration changes or in-place writes.
// The embedded reconstruction plan is generated only from approved ZIP entries.
using System;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using System.Reflection;
using System.Collections.Generic;
using System.Globalization;

[assembly: AssemblyTitle("星渡远程离线升级")]
[assembly: AssemblyDescription("从已校验的星渡远程 1.5.2 至 1.5.4 文件生成新版独立目录")]
[assembly: AssemblyVersion("1.5.5.0")]

internal static class OfflineUpgrade {
    const string Title="星渡远程 1.5.5 · 离线升级";
    const string Product="星渡远程.exe";
    const string Target="星渡远程-1.5.5";
    static readonly string[] ExeDigests={
        "e344f6a413157d1bafaf9ea11b919e4a9c91e1ecac511ff82d486cb2b85fc8d6",
        "c07008d551414d887a6f93916547eab4a23d7018b5019da1fe4c0c1cc4cbc271",
        "b55fb39222c0d8551dfc138b262f61c059615c5b6b165ac022d510e7407e3208",
        "98c18fb343ac3fce08bb5ad0e40c0233de5c28c63a3373f87f390fa0b166de8f",
        "19c53947a5cf31ca777ae1da39604cc8e760b1344f36dd565ecbd32379c91f9d",
        "89fd40c82e82ecf79cd43aa7d20c2596acfa151695501fef6fbe8e38d8c66283"
    };
    static readonly StringComparison Win=StringComparison.OrdinalIgnoreCase;
    static readonly byte[] Buffer=new byte[131072];
    static void Require(bool condition) {
        if (!condition) throw new InvalidDataException("原版文件或更新数据不完整，校验未通过。请改用完整压缩包。");
    }
    static int Number(string n) {
        int v;
        Require(Int32.TryParse(n,NumberStyles.None,CultureInfo.InvariantCulture,out v)&&v>=0&&v<=640*1024*1024);
        return v;
    }
    static string Full(string root,string relative) {
        foreach(string part in relative.Split('/'))
            Require(Regex.IsMatch(part,@"^[0-9a-zA-Z_\-\u4e00-\u9fff][0-9a-zA-Z_.\-%\u4e00-\u9fff]*$")&&!part.EndsWith("."));
        string path=Path.GetFullPath(Path.Combine(root,relative.Replace('/',Path.DirectorySeparatorChar)));
        Require(path.StartsWith(root.TrimEnd('\\')+"\\",Win));
        return path;
    }
    static void NoLinks(string path) {
        for(string here=path;!String.IsNullOrEmpty(here);here=Path.GetDirectoryName(here)) {
            Require((File.GetAttributes(here)&FileAttributes.ReparsePoint)==0);
        }
    }
    static string Digest(byte[] digest) {
        return BitConverter.ToString(digest).Replace("-","").ToLowerInvariant();
    }
    static string Digest(string path) {
        NoLinks(path);
        using(SHA256 sha=SHA256.Create())
        using(Stream data=File.OpenRead(path)) return Digest(sha.ComputeHash(data));
    }
    static void Transfer(Stream input,Stream output,int count) {
        while(count>0) {
            int read=input.Read(Buffer,0,Math.Min(Buffer.Length,count));
            Require(read>0);
            output.Write(Buffer,0,read);
            count-=read;
        }
    }
    // Only remove files that we successfully created with FileMode.CreateNew.
    // Do not traverse links or recursively delete even in the private temp tree.
    static void Discard(string temp,List<string> created,List<string> folders) {
        if(temp==null)return;
        string root=Path.GetFullPath(temp);
        foreach(string output in created)try {
            Require(output.StartsWith(root+"\\",Win));
            NoLinks(output);
            File.Delete(output);
        } catch(IOException){} catch(UnauthorizedAccessException){} catch(InvalidDataException){}
        for(int i=folders.Count-1;i>=0;i--)try {
            string folder=folders[i];
            Require(folder.Equals(root,Win)||folder.StartsWith(root+"\\",Win));
            NoLinks(folder);
            Directory.Delete(folder,false);
        } catch(IOException){} catch(UnauthorizedAccessException){} catch(InvalidDataException){}
    }
    static Stream CreateTarget(string path,List<string> created){
        if(path==null)return Stream.Null;
        Stream output=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None);
        created.Add(path);
        return output;
    }
    static void Rebuild(string original, string parent, bool checkOnly, Action<int,string> progress=null) {
        original=Path.GetFullPath(original);
        Require(Path.GetFileName(original).Equals(Product,Win));
        int edition=Array.IndexOf(ExeDigests,Digest(original));
        if(edition<0)throw new InvalidDataException("请选用完整解压的星渡远程 1.5.2 至 1.5.4 原版。未能匹配这份程序。");
        string source=Path.GetDirectoryName(original);
        string final=null,temp=null;
        List<string> created=new List<string>(),folders=new List<string>();
        if(!checkOnly) {
            parent=Path.GetFullPath(parent);
            NoLinks(parent);
            final=Full(parent,Target);
            Require(!final.StartsWith(source.TrimEnd('\\')+"\\",Win));
            if(File.Exists(final)||Directory.Exists(final))throw new IOException("目标目录已存在。请选择其他位置，原文件会保留。");
            temp=Full(parent,Target+"-准备中-"+Guid.NewGuid().ToString("N"));
            Require(!Directory.Exists(temp)&&!File.Exists(temp));
            Directory.CreateDirectory(temp);
            NoLinks(temp);
            folders.Add(temp);
        }
        try {
            HashSet<string> files=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using(Stream embedded=Assembly.GetExecutingAssembly().GetManifestResourceStream("Starferry.Update"))
            using(ZipArchive bundle=new ZipArchive(embedded,ZipArchiveMode.Read))
            using(StreamReader index=new StreamReader(bundle.GetEntry("plan.tsv").Open(),new UTF8Encoding(false,true))) {
                Require(index.ReadLine()=="Starferry 1.5.2/1.5.3/1.5.4 > 1.5.5");
                int expected=Number(index.ReadLine());
                Require(expected>=3&&expected<128);
                string line;
                while((line=index.ReadLine())!=null) {
                    string[] header=line.Split('\t');
                    Require(header.Length==4+ExeDigests.Length&&header[0]=="file"&&files.Add(header[1])&&files.Count<128);
                    Require(files.Count<=expected);
                    if(progress!=null)progress(100*(files.Count-1)/expected,"正在生成并校验 "+files.Count+" / "+expected+"   "+Path.GetFileName(header[1]));
                    string output=checkOnly?null:Full(temp,header[1]);
                    string oldFile=Full(source,header[4+edition]);
                    int length=Number(header[2]);
                    if(!checkOnly){
                        string directory=Path.GetDirectoryName(output);
                        Stack<string> pending=new Stack<string>();
                        while(!Directory.Exists(directory)) {
                            Require(directory.StartsWith(temp+"\\",Win));
                            pending.Push(directory);
                            directory=Path.GetDirectoryName(directory);
                        }
                        NoLinks(directory);
                        while(pending.Count>0){
                            directory=pending.Pop();
                            Directory.CreateDirectory(directory);
                            NoLinks(directory);
                            folders.Add(directory);
                        }
                    }
                    FileStream previous=null;
                    try {
                        using(Stream target=CreateTarget(output,created))
                        using(SHA256 hash=SHA256.Create())
                        using(CryptoStream writer=new CryptoStream(target,hash,CryptoStreamMode.Write)) {
                            int total=0;
                            while((line=index.ReadLine())!="end") {
                                Require(line!=null);
                                string[] block=line.Split('\t');
                                bool copy=block[0]=="copy";
                                Require(block.Length==(copy?2+ExeDigests.Length:3));
                                int count=Number(block[block.Length-1]);
                                Require(count>0&&count<=length-total);
                                if(copy){
                                    if(previous==null) {
                                        NoLinks(oldFile);
                                        previous=File.OpenRead(oldFile);
                                    }
                                    previous.Position=Number(block[1+edition]);
                                    Transfer(previous,writer,count);
                                } else {
                                    Require(block[0]=="data"&&Regex.IsMatch(block[1],"^data-[0-9a-f]{64}$"));
                                    ZipArchiveEntry item=bundle.GetEntry(block[1]);
                                    Require(item!=null&&item.Length==count);
                                    using(Stream raw=item.Open())Transfer(raw,writer,count);
                                }
                                total+=count;
                            }
                            writer.FlushFinalBlock();
                            Require(total==length&&Digest(hash.Hash)==header[3]);
                        }
                        if(!checkOnly) Require(Digest(output)==header[3]);
                    } finally {
                        if(previous!=null)previous.Dispose();
                    }
                }
                Require(files.Count==expected);
            }
            Require(files.Contains(Product)&&files.Contains("resources/app.asar")&&files.Contains("resources/native/StarInput.exe"));
            if(!checkOnly){
                NoLinks(temp);
                Require(Path.GetDirectoryName(temp).Equals(Path.GetDirectoryName(final),Win));
                if(progress!=null)progress(100,"文件校验完成，正在保存…");
                Directory.Move(temp,final);
                temp=null;
            }
        } finally {
            if(temp!=null)Discard(temp,created,folders);
        }
    }

#if !CHECK_UPDATE
    // Hashing and writing several hundred MB can take a while on slow disks.
    static bool WithProgress(string original,string parent){
        using(Form f=new Form())
        using(System.ComponentModel.BackgroundWorker job=new System.ComponentModel.BackgroundWorker()) {
            job.WorkerReportsProgress=true;
            job.WorkerSupportsCancellation=true;
            f.Text=Title;
            f.StartPosition=FormStartPosition.CenterScreen;
            f.FormBorderStyle=FormBorderStyle.FixedDialog;
            f.MaximizeBox=f.MinimizeBox=false;
            f.AutoScaleMode=AutoScaleMode.Dpi;
            f.ClientSize=new System.Drawing.Size(440,145);
            Label status=new Label { Text="正在核对原版文件…", AutoEllipsis=true };
            ProgressBar bar=new ProgressBar();
            Button stop=new Button { Text="取消" };
            status.SetBounds(18,17,404,25);
            bar.SetBounds(18,49,404,20);
            stop.SetBounds(330,92,92,32);
            f.Controls.AddRange(new Control[]{status,bar,stop});
            Exception failure=null;
            bool done=false,cancelled=false;
            Action cancel=delegate {
                if(!done && !job.CancellationPending){
                    stop.Enabled=false;
                    status.Text="正在取消并清理临时文件…";
                    job.CancelAsync();
                }
            };
            stop.Click+=delegate {cancel();};
            f.FormClosing+=delegate(object sender, FormClosingEventArgs e){
                if(!done && e.CloseReason==CloseReason.UserClosing){e.Cancel=true;cancel();}
            };
            job.DoWork+=delegate(object sender,System.ComponentModel.DoWorkEventArgs e){
                try{
                    Rebuild(original,parent,false,delegate(int percent,string current){
                        if(job.CancellationPending)throw new OperationCanceledException();
                        job.ReportProgress(percent,current);
                    });
                }catch(OperationCanceledException){e.Cancel=true;}
            };
            job.ProgressChanged+=delegate(object sender,System.ComponentModel.ProgressChangedEventArgs e){
                if(!done && !job.CancellationPending) {
                    status.Text=(string)e.UserState;
                    bar.Value=e.ProgressPercentage;
                    if(bar.Value==100)stop.Enabled=false;
                }
            };
            job.RunWorkerCompleted+=delegate(object sender,System.ComponentModel.RunWorkerCompletedEventArgs e){
                failure=e.Error;
                cancelled=e.Cancelled;
                done=true;
                f.Close();
            };
            f.Shown+=delegate {job.RunWorkerAsync();};
            f.ShowDialog();
            if(failure!=null)throw failure;
            return done&&!cancelled;
        }
    }
#endif
    [STAThread]
    static int Main(string[] args){
        try {
            // Verification replays all steps in memory, without filesystem writes.
            if(args.Length==2 && args[0]=="--check") {
                Rebuild(args[1],null,true);
                return 0;
            }
#if CHECK_UPDATE
            if(args.Length==3&&args[0]=="--cancel-test"){
                Rebuild(args[1],args[2],false,delegate(int percent,string value){
                    if(percent>=25)throw new OperationCanceledException();
                });
                return 2;
            }
            if(args.Length!=2)return 2;
            Rebuild(args[0],args[1],false);
            return 0;
#else
            if(args.Length!=0)return 2;
            Application.EnableVisualStyles();
            using(OpenFileDialog open=new OpenFileDialog())
            using(FolderBrowserDialog folder=new FolderBrowserDialog()){
                open.Title="选择已解压的星渡远程 1.5.2 至 1.5.4 程序";
                open.Filter="星渡远程 1.5.2 至 1.5.4|星渡远程.exe";
                open.CheckFileExists=true;
                open.Multiselect=false;
                if(open.ShowDialog()!=DialogResult.OK)return 0;
                folder.Description="选择放置新版的上级文件夹。将新建“"+Target+"”，请预留 500 MB。";
                folder.SelectedPath=Path.GetDirectoryName(Path.GetDirectoryName(open.FileName));
                if(folder.ShowDialog()!=DialogResult.OK)return 0;
                string path=Full(folder.SelectedPath,Target);
                if(MessageBox.Show("将从原版生成完整的新版目录，原版文件会保留。\n\n"+path+"\n\n继续生成？",Title,
                    MessageBoxButtons.OKCancel,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.OK)return 0;
                if(!WithProgress(open.FileName,folder.SelectedPath))return 0;
                MessageBox.Show("已生成新版并逐个核对文件。\n\n"+path+"\n\n请先退出旧版，再打开新目录里的星渡远程.exe。",Title,MessageBoxButtons.OK,MessageBoxIcon.Information);
                return 0;
            }
#endif
        } catch(Exception ex) {
#if CHECK_UPDATE
            Console.Error.WriteLine(ex.Message);
#else
            if(args.Length==0) MessageBox.Show("未完成升级。原文件未改动。\n"+ex.Message+"\n请确认空间充足且有写入权限，或改用完整压缩包。",Title,MessageBoxButtons.OK,MessageBoxIcon.Warning);
#endif
            return 1;
        }
    }
}
